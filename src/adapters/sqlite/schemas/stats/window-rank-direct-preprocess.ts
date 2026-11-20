/**
 * Direct MCP preprocessing helpers for `sqlite_window_rank` /
 * `sqlite_stats_windowRank`. Isolated from `src/codemode/`.
 */

import { z } from "zod";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  statsDirectNullToUndefined,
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

export const DIRECT_RANK_ORDER_KEYS = [
  ...DIRECT_ROW_NUMBER_ORDER_KEYS,
  "valueColumn",
  "targetColumn",
  "rankColumn",
] as const;

export const DirectRankTypeOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["rank", "dense_rank", "percent_rank", "cume_dist"]).optional(),
);

export const WINDOW_RANK_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  orderDirection: "direction",
  sortOrder: "direction",
  dir: "direction",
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

const RANK_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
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
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
  "rankType",
  "type",
  "method",
  "function",
  "rankFunction",
  "func",
  "mode",
  "rank",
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
  "n",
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

function stripBlankRankAliases(obj: Record<string, unknown>): void {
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
    "rankColumn",
  ]);
  stripBlankGroup(obj, "partitionBy", [
    "partition",
    "partitionColumn",
    "groupBy",
    "groupByColumn",
    "groupColumn",
  ]);
  stripBlankGroup(obj, "direction", ["orderDirection", "sortOrder", "dir"]);
  stripBlankGroup(obj, "rankType", [
    "type",
    "method",
    "function",
    "rankFunction",
    "func",
    "mode",
    "rank",
  ]);
}

/**
 * Extract omitted-table dotted `orderBy` context for Direct MCP
 * `sqlite_window_rank` / `sqlite_stats_windowRank`.
 */
export function extractDirectRankDottedContext(raw: unknown): {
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
  const orderStr = pickString(DIRECT_RANK_ORDER_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_ROW_NUMBER_SCHEMA_KEYS),
    dottedOrderBy: orderStr?.includes(".") === true ? orderStr : undefined,
  };
}

/**
 * Strict Direct MCP preprocessor for `sqlite_window_rank` /
 * `sqlite_stats_windowRank`.
 */
export function preprocessWindowRankDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of RANK_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankRankAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, WINDOW_RANK_DIRECT_ALIAS_MAP);
  stripBlankRankAliases(obj);
  normalizeWherePolymorphism(obj);

  if (obj["direction"] !== undefined) {
    const dirVal = obj["direction"];
    if (typeof dirVal === "string") {
      const trimmed = dirVal.trim();
      if (trimmed === "") {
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
