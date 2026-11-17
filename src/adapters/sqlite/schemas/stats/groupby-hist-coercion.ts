/**
 * Code Mode Coercers & Alias Maps for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Cycle-free Code Mode scalar/enum coercers and snake_case/camelCase alias maps.
 */

import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

export const isBlankIdentString = (v: string): boolean =>
  v
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim() === "";

export const isUnsetIdent = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && isBlankIdentString(v));

export const statsNullOrBlankToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleStatsValue(v);
  if (unwrapped === null) return undefined;
  if (typeof unwrapped === "string" && isBlankIdentString(unwrapped)) {
    return undefined;
  }
  return unwrapped;
};

export const coerceGroupByValueCol = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string" && isBlankIdentString(val)) {
    return undefined;
  }
  if (val === 1 || val === 1n) return "1";
  return val;
};

export const coerceStatsNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      const num = Number(val);
      return Object.is(num, -0) ? 0 : num;
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const normalizeEnumToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase();

export const coerceGroupByOrderBy = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "value" || lower === "group") return lower;
  }
  return val;
};

export const coerceStatsOrderDirection = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "asc" || lower === "ascending") return "asc";
    if (lower === "desc" || lower === "descending") return "desc";
  }
  return val;
};

export const coerceGroupByOrderOrDirection = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "value" || lower === "group") return lower;
    if (lower === "asc" || lower === "ascending") return "asc";
    if (lower === "desc" || lower === "descending") return "desc";
  }
  return val;
};

const SHARED_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
};

export const GROUP_BY_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_SNAKE_ALIAS_MAP,
  group_by_column: "groupByColumn",
  group_by: "groupBy",
  group_column: "groupColumn",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  max_groups: "maxGroups",
  max_results: "maxResults",
  max_rows: "maxRows",
};

export const HISTOGRAM_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_SNAKE_ALIAS_MAP,
  num_buckets: "numBuckets",
  bucket_count: "bucketCount",
  bin_count: "binCount",
};

export const GROUP_BY_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  column: "valueColumn",
  columnName: "valueColumn",
  col: "valueColumn",
  field: "valueColumn",
  targetColumn: "valueColumn",
  groupBy: "groupByColumn",
  groupColumn: "groupByColumn",
  by: "groupByColumn",
  group: "groupByColumn",
  statistic: "stat",
  agg: "stat",
  aggregate: "stat",
  aggregation: "stat",
  operation: "stat",
  fn: "stat",
  func: "stat",
  sortBy: "orderBy",
  direction: "orderDirection",
  sortOrder: "orderDirection",
  dir: "orderDirection",
  maxGroups: "limit",
  maxResults: "limit",
  maxRows: "limit",
  max: "limit",
  n: "limit",
  top: "limit",
};

export const HISTOGRAM_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  numBuckets: "buckets",
  bins: "buckets",
  nbins: "buckets",
  bucketCount: "buckets",
  binCount: "buckets",
  tiles: "buckets",
  groups: "buckets",
  n: "buckets",
  count: "buckets",
};
