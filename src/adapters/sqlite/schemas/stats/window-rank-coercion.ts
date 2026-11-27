/**
 * Code Mode Alias Maps & Field Coercion Helpers for sqlite_window_rank and sqlite_stats_windowRank
 * Isolated from `src/codemode/` to prevent ESM circular dependencies.
 */

import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
} from "./window-common-fields.js";

export const WINDOW_RANK_TYPE_MAP: ReadonlyMap<string, string> = new Map([
  ["rank", "rank"],
  ["dense_rank", "dense_rank"],
  ["dense-rank", "dense_rank"],
  ["denserank", "dense_rank"],
  ["dense", "dense_rank"],
  ["percent_rank", "percent_rank"],
  ["percent-rank", "percent_rank"],
  ["percentrank", "percent_rank"],
  ["percent", "percent_rank"],
  ["pct_rank", "percent_rank"],
  ["pct-rank", "percent_rank"],
  ["pctrank", "percent_rank"],
  ["pct", "percent_rank"],
  ["cume_dist", "cume_dist"],
  ["cume-dist", "cume_dist"],
  ["cumedist", "cume_dist"],
  ["cume", "cume_dist"],
  ["cumulative", "cume_dist"],
  ["cumulative_dist", "cume_dist"],
  ["cumulative-dist", "cume_dist"],
  ["cumulativedist", "cume_dist"],
  ["cumulative_distribution", "cume_dist"],
  ["cumulative-distribution", "cume_dist"],
  ["cumulativedistribution", "cume_dist"],
]);

export const RANK_ORDER_CANDIDATE_KEYS = [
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

export const RANK_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

export const RANK_NON_SCALAR_KEYS = new Set<string>([
  ...RANK_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const RANK_OPTIONS_KEY_SET = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "schema",
  "database",
  "db",
  "alias",
  ...RANK_ORDER_CANDIDATE_KEYS,
  "order_by",
  "sort_by",
  "order_column",
  "sort_column",
  "column_name",
  "value_column",
  "target_column",
  "rank_column",
  ...RANK_DIRECTION_KEYS,
  "order_direction",
  "sort_order",
  "rankType",
  "rank_type",
  "type",
  "method",
  "function",
  "rankFunction",
  "rank_function",
  "func",
  "mode",
  "rank",
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  "partition_by",
  "partition_column",
  "group_by",
  "group_by_column",
  "group_column",
  ...WINDOW_SELECT_COL_KEYS,
  "select_columns",
  "include_columns",
  "return_columns",
  "column_names",
  "select_column",
  "limit",
  "n",
  "top",
  "max",
  "count",
  "maxResults",
  "maxRows",
  "max_results",
  "max_rows",
  "offset",
  "pageOffset",
  "skip",
  "page_offset",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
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
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const normalized = trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return WINDOW_RANK_TYPE_MAP.get(normalized) ?? val;
  }
  return val;
};
