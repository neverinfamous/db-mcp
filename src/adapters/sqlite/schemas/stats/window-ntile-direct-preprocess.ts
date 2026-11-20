/**
 * Direct MCP preprocessing helpers for `sqlite_window_ntile` /
 * `sqlite_stats_windowNtile`. Isolated from `src/codemode/`.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  DIRECT_ROW_NUMBER_ORDER_KEYS,
  DIRECT_ROW_NUMBER_SCHEMA_KEYS,
  DIRECT_ROW_NUMBER_TABLE_KEYS,
  WINDOW_DIRECTION_REGEX,
  deriveDirectRowNumberTableFromOrderBy,
} from "./window-row-number-direct-preprocess.js";

export const NTILE_DIRECT_BUCKET_CANDIDATE_KEYS = [
  "buckets",
  "numBuckets",
  "tiles",
  "bucketCount",
  "ntiles",
  "quantiles",
  "groups",
] as const;

export const NTILE_DIRECT_ORDER_KEYS = [
  ...DIRECT_ROW_NUMBER_ORDER_KEYS,
  "valueColumn",
  "targetColumn",
] as const;

export const NTILE_DIRECT_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

export const WINDOW_NTILE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  numBuckets: "buckets",
  tiles: "buckets",
  bucketCount: "buckets",
  ntiles: "buckets",
  quantiles: "buckets",
  groups: "buckets",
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
  orderDirection: "direction",
  sortOrder: "direction",
  dir: "direction",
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

const NTILE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "buckets",
  "numBuckets",
  "tiles",
  "bucketCount",
  "ntiles",
  "quantiles",
  "groups",
  "n",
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
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
  "partitionBy",
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
  "limit",
  "top",
  "max",
  "count",
  "maxResults",
  "maxRows",
  "offset",
  "pageOffset",
  "skip",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
] as const;

function stripBlankNtileAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "orderBy", [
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
  ]);
  stripBlankGroup(obj, "partitionBy", [
    "partition",
    "partitionColumn",
    "groupBy",
    "groupByColumn",
    "groupColumn",
  ]);
  stripBlankGroup(obj, "direction", ["orderDirection", "sortOrder", "dir"]);
}

/**
 * Extract omitted-table dotted `orderBy` context for Direct MCP
 * `sqlite_window_ntile` / `sqlite_stats_windowNtile`.
 */
export function extractDirectNtileDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedOrderBy: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedOrderBy: undefined,
    };
  }
  const hasTable = DIRECT_ROW_NUMBER_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (v === undefined || v === null) continue;
      return typeof v === "string" && v.trim() !== "" ? v : undefined;
    }
    return undefined;
  };
  const orderStr = pickString(NTILE_DIRECT_ORDER_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_ROW_NUMBER_SCHEMA_KEYS),
    dottedOrderBy: orderStr?.includes(".") === true ? orderStr : undefined,
  };
}

/**
 * Strict Direct MCP preprocessor for `sqlite_window_ntile` /
 * `sqlite_stats_windowNtile`.
 */
export function preprocessWindowNtileDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of NTILE_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankNtileAliases(obj);

  // [INVARIANT] `n` maps to `buckets` when no explicit bucket key is present;
  // when `buckets` (or another bucket alias) is provided, `n` resolves to `limit`.
  const hasExplicitBuckets = NTILE_DIRECT_BUCKET_CANDIDATE_KEYS.some(
    (k) => obj[k] !== undefined && obj[k] !== null,
  );
  if (!hasExplicitBuckets && obj["n"] !== undefined) {
    obj["buckets"] = obj["n"];
    Reflect.deleteProperty(obj, "n");
  }

  resolveDirectAliasesNoBlankOverride(obj, WINDOW_NTILE_DIRECT_ALIAS_MAP);
  stripBlankNtileAliases(obj);
  normalizeWherePolymorphism(obj);

  if (obj["direction"] !== undefined) {
    const dirVal = obj["direction"];
    if (typeof dirVal === "string") {
      const trimmed = dirVal.trim();
      if (
        trimmed === "" &&
        !["orderDirection", "sortOrder", "dir"].some((k) => k in obj)
      ) {
        Reflect.deleteProperty(obj, "direction");
      } else if (WINDOW_DIRECTION_REGEX.test(trimmed)) {
        if (
          typeof obj["orderBy"] === "string" &&
          obj["orderBy"].trim() !== ""
        ) {
          obj["orderBy"] = appendOrderDirection(obj["orderBy"], trimmed);
          Reflect.deleteProperty(obj, "direction");
        }
      } else {
        obj["direction"] = trimmed;
      }
    }
  }

  deriveDirectRowNumberTableFromOrderBy(obj);
  return obj;
}
