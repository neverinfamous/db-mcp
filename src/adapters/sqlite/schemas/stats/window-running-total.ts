/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_running_total and sqlite_stats_windowRunningTotal
 *
 * - `WindowRunningTotalSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `WindowRunningTotalValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   standalone sort direction modifiers, defaults (`limit: 20`), and rejecting
 *   non-plain JS objects.
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { statsTableAliasFields, statsWhereFields } from "./topn-and-distinct.js";
import {
  WINDOW_CUMULATIVE_COLUMN_CANDIDATE_KEYS,
  WINDOW_ORDER_CANDIDATE_KEYS,
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
  createWindowCumulativeColumnAliasFields,
  deriveWindowTableFromOrderBy,
  qualifyBuiltinSchemaPrefix,
  windowDirectionModifierAliasFields,
  windowLimitAliasFields,
  windowOffsetAliasFields,
  windowOrderByAliasFields,
  windowPartitionAliasFields,
  windowSelectColumnsAliasFields,
} from "./window-common-fields.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number.js";

const CUMULATIVE_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

const CUMULATIVE_NON_SCALAR_KEYS = new Set<string>([
  ...WINDOW_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  sum_column: "sumColumn",
  total_column: "totalColumn",
  avg_column: "avgColumn",
  average_column: "averageColumn",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  partition_by: "partitionBy",
  partition_column: "partitionColumn",
  group_by: "groupBy",
  group_by_column: "groupByColumn",
  group_column: "groupColumn",
  select_columns: "selectColumns",
  include_columns: "includeColumns",
  return_columns: "returnColumns",
  column_names: "columnNames",
  select_column: "selectColumn",
  max_results: "maxResults",
  max_rows: "maxRows",
  page_offset: "pageOffset",
  where_clause: "whereClause",
};

export const WINDOW_RUNNING_TOTAL_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  col: "column",
  columnName: "column",
  targetColumn: "column",
  valueColumn: "column",
  field: "column",
  sumColumn: "column",
  totalColumn: "column",
  avgColumn: "column",
  averageColumn: "column",
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  partition: "partitionBy",
  partitionColumn: "partitionBy",
  groupBy: "partitionBy",
  groupByColumn: "partitionBy",
  groupColumn: "partitionBy",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
  n: "limit",
  top: "limit",
  max: "limit",
  count: "limit",
  maxResults: "limit",
  maxRows: "limit",
  pageOffset: "offset",
  skip: "offset",
};

const CUMULATIVE_ORDER_DIRECTION_RE =
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i;

const normalizeOrderDirection = (
  dv: string,
): string | typeof INVALID_STATS_INPUT | undefined => {
  const trimmed = dv.trim();
  if (trimmed === "") return undefined;
  const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
  return CUMULATIVE_ORDER_DIRECTION_RE.test(clean) ? clean : INVALID_STATS_INPUT;
};

export function wasCumulativeSelectColumnsSingleString(
  raw: unknown,
  methodName = "windowRunningTotal",
): boolean {
  const unwrapped = unwrapStatsContainer(raw, methodName);
  if (!isRecord(unwrapped)) return false;
  for (const key of [
    ...WINDOW_SELECT_COL_KEYS,
    "select_columns",
    "include_columns",
    "return_columns",
    "column_names",
    "select_column",
  ]) {
    const val = unwrapped[key];
    if (typeof val === "string" && !val.trim().startsWith("[")) {
      return true;
    }
  }
  return false;
}

function normalizeCumulativeTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = WINDOW_CUMULATIVE_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  const hasExplicitOrder = WINDOW_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
  );
  if (hasExplicitColumn && hasExplicitOrder) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t1;
      preObj["table"] = t0;
    } else if (!hasExplicitColumn) {
      preObj["table"] = t0;
      preObj["column"] = t1;
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

export function preprocessCumulativeWindowPreSplit(
  raw: unknown,
  methodName = "windowRunningTotal",
  snakeAliasMap: Readonly<Record<string, string>> = WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  aliasMap: Readonly<Record<string, string>> = WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  extraNullableKeys: readonly string[] = [],
): unknown {
  const unwrapped = unwrapStatsContainer(raw, methodName);
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) return unwrapped;

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, snakeAliasMap);
  normalizeCumulativeTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!CUMULATIVE_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  for (const clauseKey of [
    ...WINDOW_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, aliasMap);
  if (!isRecord(moved)) return moved;
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, aliasMap);

  let resolvedDir: string | undefined;
  for (const dirKey of CUMULATIVE_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (
        dv === INVALID_STATS_INPUT ||
        typeof dv !== "string" ||
        isNonPlainStatsObject(dv)
      ) {
        return INVALID_STATS_INPUT;
      }
      const normalizedDir = normalizeOrderDirection(dv);
      if (normalizedDir === INVALID_STATS_INPUT) {
        return INVALID_STATS_INPUT;
      }
      if (normalizedDir !== undefined) {
        resolvedDir ??= normalizedDir;
      }
    }
    Reflect.deleteProperty(obj, dirKey);
  }
  if (resolvedDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedDir);
    } else {
      obj["direction"] = resolvedDir;
    }
  }

  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  for (const k of [
    "partitionBy",
    "selectColumns",
    "whereClause",
    "conditions",
    "limit",
    "offset",
    ...extraNullableKeys,
  ]) {
    if (obj[k] === null) Reflect.deleteProperty(obj, k);
  }

  return obj;
}

export function preprocessCumulativeWindowInput(pre: unknown): unknown {
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) return pre;
  const obj: Record<string, unknown> = { ...pre };

  const isMissingTable = isUnsetIdent(obj["table"]);
  const rawTableStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlyTable =
    rawTableStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTableStr.trim()).trim());
  if (
    (isMissingTable || isSchemaOnlyTable) &&
    typeof obj["column"] === "string"
  ) {
    const splitCol = splitRowNumberDottedRef(obj["column"]);
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitCol.table.trim()).trim(),
        ))
    ) {
      obj["table"] =
        isSchemaOnlyTable && isUnsetIdent(obj["schema"])
          ? qualifyBuiltinSchemaPrefix(rawTableStr, splitCol.table)
          : splitCol.table;
      obj["column"] = splitCol.column;
    }
  }

  deriveWindowTableFromOrderBy(obj);

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (
    typeof obj["table"] === "string" &&
    typeof obj["column"] === "string" &&
    isUnsetIdent(obj["orderBy"])
  ) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = obj["column"];
      obj["column"] = split.column;
    }
  }

  if (typeof obj["direction"] === "string") {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], obj["direction"]);
    }
    Reflect.deleteProperty(obj, "direction");
  }

  return obj;
}

export function preprocessWindowRunningTotalPreSplit(raw: unknown): unknown {
  return preprocessCumulativeWindowPreSplit(raw, "windowRunningTotal");
}

export function preprocessWindowRunningTotalInput(raw: unknown): unknown {
  return preprocessCumulativeWindowInput(
    preprocessWindowRunningTotalPreSplit(raw),
  );
}

export const WindowRunningTotalSchema = z
  .object({
    ...statsTableAliasFields,
    ...createWindowCumulativeColumnAliasFields(
      "Numeric column to calculate running total",
    ),
    ...windowOrderByAliasFields,
    ...windowDirectionModifierAliasFields,
    ...windowPartitionAliasFields,
    ...windowSelectColumnsAliasFields,
    ...windowLimitAliasFields,
    ...windowOffsetAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const WindowRunningTotalPostPreprocessSchema =
  WindowRunningTotalSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column to calculate running total"),
    orderBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1))
      .describe("Column(s) to order by (usually date/time)"),
    partitionBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition by"),
    limit: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(1000).optional().default(20),
      )
      .describe("Maximum rows to return (1-1000, default: 20)"),
  }).strict();

export const WindowRunningTotalValidationSchema = z.preprocess(
  preprocessWindowRunningTotalInput,
  WindowRunningTotalPostPreprocessSchema,
);

export type WindowRunningTotalInput = z.infer<
  typeof WindowRunningTotalValidationSchema
>;
