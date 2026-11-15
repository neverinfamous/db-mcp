/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_rank and sqlite_stats_windowRank
 *
 * - `WindowRankSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `WindowRankValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   defaults (`rankType: "rank"`, `limit: 20`), and rejecting non-plain JS objects.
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
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
  WindowClauseOptionalSchema,
  WindowStringOptionalSchema,
  deriveWindowTableFromOrderBy,
  windowLimitAliasFields,
  windowOffsetAliasFields,
  windowPartitionAliasFields,
  windowSelectColumnsAliasFields,
} from "./window-common-fields.js";
import {
  coerceWindowClauseField,
  splitRowNumberDottedRef,
} from "./window-row-number.js";

export const WINDOW_RANK_TYPE_MAP: Readonly<Record<string, string>> = {
  rank: "rank",
  dense_rank: "dense_rank",
  "dense-rank": "dense_rank",
  denserank: "dense_rank",
  dense: "dense_rank",
  percent_rank: "percent_rank",
  "percent-rank": "percent_rank",
  percentrank: "percent_rank",
  percent: "percent_rank",
  pct_rank: "percent_rank",
  "pct-rank": "percent_rank",
  pctrank: "percent_rank",
  pct: "percent_rank",
  cume_dist: "cume_dist",
  "cume-dist": "cume_dist",
  cumedist: "cume_dist",
  cume: "cume_dist",
  cumulative: "cume_dist",
  cumulative_dist: "cume_dist",
  "cumulative-dist": "cume_dist",
  cumulativedist: "cume_dist",
  cumulative_distribution: "cume_dist",
  "cumulative-distribution": "cume_dist",
  cumulativedistribution: "cume_dist",
};

const RANK_ORDER_CANDIDATE_KEYS = [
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
  "valueColumn",
  "targetColumn",
  "rankColumn",
] as const;

const RANK_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

const RANK_NON_SCALAR_KEYS = new Set<string>([
  ...RANK_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const WINDOW_RANK_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  rank_column: "rankColumn",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  rank_type: "rankType",
  rank_function: "rankFunction",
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

export const WINDOW_RANK_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  valueColumn: "orderBy",
  targetColumn: "orderBy",
  rankColumn: "orderBy",
  type: "rankType",
  method: "rankType",
  function: "rankType",
  rankFunction: "rankType",
  func: "rankType",
  mode: "rankType",
  rank: "rankType",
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

export const coerceWindowRankType = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const normalized = trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return WINDOW_RANK_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

function normalizeRankTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitOrder = RANK_ORDER_CANDIDATE_KEYS.some(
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

export function preprocessWindowRankPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "windowRank");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, WINDOW_RANK_SNAKE_ALIAS_MAP);
  normalizeRankTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!RANK_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  for (const clauseKey of [
    ...RANK_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_RANK_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_RANK_ALIAS_MAP);

  let resolvedDir: string | undefined;
  for (const dirKey of RANK_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (
        dv === INVALID_STATS_INPUT ||
        typeof dv !== "string" ||
        isNonPlainStatsObject(dv)
      ) {
        return INVALID_STATS_INPUT;
      }
      const trimmed = dv.trim();
      const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
      if (
        trimmed !== "" &&
        !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
          clean,
        )
      ) {
        return INVALID_STATS_INPUT;
      }
      if (clean !== "") {
        resolvedDir ??= clean;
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
  if (obj["rankType"] === null) {
    Reflect.deleteProperty(obj, "rankType");
  }

  return obj;
}

export function preprocessWindowRankInput(raw: unknown): unknown {
  const pre = preprocessWindowRankPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  deriveWindowTableFromOrderBy(obj);
  if (typeof obj["table"] === "string" && isUnsetIdent(obj["orderBy"])) {
    const split = splitRowNumberDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = split.column;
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

const WindowRankTypeOptionalSchema = z.preprocess(
  coerceWindowRankType,
  z.enum(["rank", "dense_rank", "percent_rank", "cume_dist"]).optional(),
);

export const WindowRankSchema = z
  .object({
    ...statsTableAliasFields,
    orderBy: WindowClauseOptionalSchema.describe(
      "Column(s) to order by (determines rank)",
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
    valueColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    targetColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    rankColumn: WindowClauseOptionalSchema.describe("Alias for orderBy"),
    direction: WindowStringOptionalSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: WindowStringOptionalSchema.describe("Alias for direction"),
    sortOrder: WindowStringOptionalSchema.describe("Alias for direction"),
    dir: WindowStringOptionalSchema.describe("Alias for direction"),
    rankType: WindowRankTypeOptionalSchema.describe(
      "Rank function type: 'rank' (default), 'dense_rank', 'percent_rank', or 'cume_dist'",
    ),
    type: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    method: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    function: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    rankFunction: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    func: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    mode: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    rank: WindowRankTypeOptionalSchema.describe("Alias for rankType"),
    ...windowPartitionAliasFields,
    ...windowSelectColumnsAliasFields,
    ...windowLimitAliasFields,
    ...windowOffsetAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const WindowRankPostPreprocessSchema = WindowRankSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  orderBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1))
    .describe("Column(s) to order by (determines rank)"),
  rankType: z
    .preprocess(
      coerceWindowRankType,
      z
        .enum(["rank", "dense_rank", "percent_rank", "cume_dist"])
        .optional()
        .default("rank"),
    )
    .describe(
      "Rank function type: 'rank' (default), 'dense_rank', 'percent_rank', or 'cume_dist'",
    ),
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

export const WindowRankValidationSchema = z.preprocess(
  preprocessWindowRankInput,
  WindowRankPostPreprocessSchema,
);

export type WindowRankInput = z.infer<typeof WindowRankValidationSchema>;
