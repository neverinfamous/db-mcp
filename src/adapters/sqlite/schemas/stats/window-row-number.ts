/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_row_number and sqlite_stats_windowRowNumber
 *
 * - `WindowRowNumberSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `WindowRowNumberValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   defaults (`limit: 20`), and rejecting non-plain JS objects.
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  statsNullToUndefined,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import { appendOrderDirection, normalizeWindowClauseList } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import {
  LimitIntOptionalSchema,
  coerceSelectColumns,
  statsTableAliasFields,
  statsWhereFields,
} from "./topn-and-distinct.js";

const ROW_NUMBER_ORDER_CANDIDATE_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
  "column",
  "col",
  "columnName",
  "field",
] as const;

const ROW_NUMBER_PARTITION_CANDIDATE_KEYS = [
  "partitionBy",
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
] as const;

const ROW_NUMBER_SELECT_COL_KEYS = [
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
] as const;

const ROW_NUMBER_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

const ROW_NUMBER_NON_SCALAR_KEYS = new Set<string>([
  ...ROW_NUMBER_ORDER_CANDIDATE_KEYS,
  ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ...ROW_NUMBER_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  table_name: "tableName",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  column_name: "columnName",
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

export const WINDOW_ROW_NUMBER_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  column: "orderBy",
  col: "orderBy",
  columnName: "orderBy",
  field: "orderBy",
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

export const coerceWindowClauseField = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  if (isSetValue(rawVal)) {
    const arr = Array.from(rawVal);
    if (arr.some(isNonPlainStatsObject)) return INVALID_STATS_INPUT;
    return normalizeWindowClauseList(arr);
  }
  if (Array.isArray(rawVal)) {
    if (rawVal.some(isNonPlainStatsObject)) return INVALID_STATS_INPUT;
  }
  return normalizeWindowClauseList(rawVal);
};

export function splitRowNumberDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedRef(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

function deriveRowNumberTableFromOrderBy(obj: Record<string, unknown>): void {
  const isMissingTable = isUnsetIdent(obj["table"]);
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
  if (
    (!isMissingTable && !isSchemaOnlyTable) ||
    typeof obj["orderBy"] !== "string"
  ) {
    return;
  }
  const rawOrder = obj["orderBy"].trim();
  const maskedOrder = rawOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    (m) => "x".repeat(m.length),
  );
  const commaIdx = maskedOrder.indexOf(",");
  if (commaIdx === -1) {
    const splitOrder = splitRowNumberDottedRef(rawOrder);
    if (
      splitOrder !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitOrder.table.trim()).trim(),
        ))
    ) {
      if (isSchemaOnlyTable && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitOrder.table;
      obj["orderBy"] = splitOrder.column;
    }
    return;
  }

  const firstClause = rawOrder.slice(0, commaIdx).trim();
  const firstColOnly = firstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const unquotedFirstClause = unquoteIdentifier(firstClause);
  const unquotedFirstColOnly = unquotedFirstClause.replace(
    /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
    "",
  );
  const splitFirst =
    splitDottedRef(firstColOnly) ?? splitDottedRef(unquotedFirstColOnly);
  if (
    splitFirst !== null &&
    (!isSchemaOnlyTable ||
      !/^(?:main|temp)$/i.test(
        unquoteIdentifier(splitFirst.table.trim()).trim(),
      ))
  ) {
    if (isSchemaOnlyTable && isUnsetIdent(obj["schema"])) {
      obj["schema"] = obj["table"];
    }
    obj["table"] = splitFirst.table;
    if (splitDottedRef(firstColOnly) === null) {
      const modMatch =
        /(\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
          unquotedFirstClause,
        );
      const rebuiltFirst = `${splitFirst.column}${modMatch?.[1] ?? ""}`;
      obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
    }
  }
}

function normalizeRowNumberTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitOrder = ROW_NUMBER_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
  );
  if (hasExplicitOrder) {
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
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

export function preprocessWindowRowNumberPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "windowRowNumber");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP);
  normalizeRowNumberTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!ROW_NUMBER_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  for (const clauseKey of [
    ...ROW_NUMBER_ORDER_CANDIDATE_KEYS,
    ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_ROW_NUMBER_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_ROW_NUMBER_ALIAS_MAP);

  let resolvedDir: unknown;
  for (const dirKey of ROW_NUMBER_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (dv === INVALID_STATS_INPUT || typeof dv !== "string" || isNonPlainStatsObject(dv)) {
        return INVALID_STATS_INPUT;
      }
      const trimmed = dv.trim();
      const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
      if (trimmed !== "" && !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(clean)) {
        return INVALID_STATS_INPUT;
      }
      if (clean !== "") resolvedDir ??= clean;
    }
    Reflect.deleteProperty(obj, dirKey);
  }
  if (resolvedDir !== undefined) {
    if (isUnsetIdent(obj["orderBy"])) {
      obj["direction"] = resolvedDir;
    } else {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedDir);
    }
  }
  if (typeof obj["partitionBy"] === "string" && obj["partitionBy"].trim() === "") {
    Reflect.deleteProperty(obj, "partitionBy");
  }

  return obj;
}

export function preprocessWindowRowNumberInput(raw: unknown): unknown {
  const pre = preprocessWindowRowNumberPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  deriveRowNumberTableFromOrderBy(obj);
  if (typeof obj["table"] === "string" && isUnsetIdent(obj["orderBy"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = split.column;
    }
  }
  if (obj["direction"] !== undefined) {
    obj["orderBy"] = appendOrderDirection(obj["orderBy"], obj["direction"]);
    Reflect.deleteProperty(obj, "direction");
  }
  return obj;
}

const WindowClauseOptionalSchema = z.preprocess(
  coerceWindowClauseField,
  z.string().optional(),
);

const WindowSelectColsOptionalSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

const OffsetIntOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(0).optional(),
);

const WindowDirectionOptionalSchema = z.preprocess(
  statsNullToUndefined,
  z.string().optional(),
);

export const WindowRowNumberSchema = z
  .object({
    ...statsTableAliasFields,
    orderBy: WindowClauseOptionalSchema.describe(
      "Column(s) to order by (determines sequential row_number)",
    ),
    order: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    sort: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    sortBy: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    orderColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    sortColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    column: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    col: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    columnName: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    field: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    direction: WindowDirectionOptionalSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: WindowDirectionOptionalSchema.describe(
      "Alias for direction",
    ),
    sortOrder: WindowDirectionOptionalSchema.describe("Alias for direction"),
    dir: WindowDirectionOptionalSchema.describe("Alias for direction"),
    partitionBy: WindowClauseOptionalSchema.describe(
      "Optional column(s) to partition row numbering by",
    ),
    partition: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
    partitionColumn: WindowClauseOptionalSchema.describe(
      "Alias for partitionBy",
    ),
    groupBy: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
    groupByColumn: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
    groupColumn: WindowClauseOptionalSchema.describe("Alias for partitionBy"),
    selectColumns: WindowSelectColsOptionalSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    columns: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
    includeColumns: WindowSelectColsOptionalSchema.describe(
      "Alias for selectColumns",
    ),
    select: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
    returnColumns: WindowSelectColsOptionalSchema.describe(
      "Alias for selectColumns",
    ),
    cols: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
    fields: WindowSelectColsOptionalSchema.describe("Alias for selectColumns"),
    columnNames: WindowSelectColsOptionalSchema.describe(
      "Alias for selectColumns",
    ),
    selectColumn: WindowSelectColsOptionalSchema.describe(
      "Alias for selectColumns",
    ),
    limit: LimitIntOptionalSchema.describe(
      "Maximum rows to return (1-1000, default: 20)",
    ),
    n: LimitIntOptionalSchema.describe("Alias for limit"),
    top: LimitIntOptionalSchema.describe("Alias for limit"),
    max: LimitIntOptionalSchema.describe("Alias for limit"),
    count: LimitIntOptionalSchema.describe("Alias for limit"),
    maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
    maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
    offset: OffsetIntOptionalSchema.describe("Number of rows to skip"),
    pageOffset: OffsetIntOptionalSchema.describe("Alias for offset"),
    skip: OffsetIntOptionalSchema.describe("Alias for offset"),
    ...statsWhereFields,
  })
  .strict();

export const WindowRowNumberPostPreprocessSchema =
  WindowRowNumberSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    orderBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1))
      .describe("Column(s) to order by (determines sequential row_number)"),
    partitionBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition row numbering by"),
    limit: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(1000).optional().default(20),
      )
      .describe("Maximum rows to return (1-1000, default: 20)"),
  }).strict();

export const WindowRowNumberValidationSchema = z.preprocess(
  preprocessWindowRowNumberInput,
  WindowRowNumberPostPreprocessSchema,
);

export type WindowRowNumberInput = z.infer<
  typeof WindowRowNumberValidationSchema
>;
