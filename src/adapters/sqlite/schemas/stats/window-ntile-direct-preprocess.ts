/**
 * Direct MCP preprocessing helpers for `sqlite_window_ntile` /
 * `sqlite_stats_windowNtile`. Isolated from `src/codemode/`.
 */

import type { z } from "zod";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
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

export const NTILE_DIRECT_PARTITION_KEYS = [
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
] as const;

/**
 * Reject blank or quoted-empty identifier strings on non-canonical table,
 * orderBy, and partitionBy aliases when canonical values are already set.
 */
export function rejectBlankDirectNtileAliases(
  data: unknown,
  ctx: z.RefinementCtx,
): void {
  if (!isRecord(data)) return;
  for (const key of [
    ...DIRECT_ROW_NUMBER_TABLE_KEYS.filter((k) => k !== "table"),
    ...NTILE_DIRECT_ORDER_KEYS.filter((k) => k !== "orderBy"),
    ...NTILE_DIRECT_PARTITION_KEYS,
  ]) {
    const val = data[key];
    if (typeof val === "string" && isBlankIdentifierValue(val)) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: "Identifier cannot be blank",
      });
    }
  }
}

/**
 * Base Direct MCP preprocessor for `sqlite_window_ntile` /
 * `sqlite_stats_windowNtile` (dirty guards, null deletion, blank-alias
 * stripping, alias resolution without blank canonical overrides, `n` mapping,
 * WHERE polymorphism, and `direction` validation/merging) without prematurely
 * splitting dotted `orderBy` strings at the last dot.
 */
export function preprocessWindowNtileDirectBase(raw: unknown): unknown {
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
  // when `buckets` (or another bucket alias) is provided, `n` falls
  // through to `WINDOW_NTILE_ALIAS_MAP` where it resolves to `limit`.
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

  for (const dk of ["orderDirection", "sortOrder", "dir"] as const) {
    const val = obj[dk];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed === "") {
        Reflect.deleteProperty(obj, dk);
      } else {
        obj[dk] = trimmed;
      }
    }
  }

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
          obj["orderBy"].trim() !== "" &&
          !isBlankIdentifierValue(obj["orderBy"])
        ) {
          obj["orderBy"] = appendOrderDirection(obj["orderBy"], trimmed);
          Reflect.deleteProperty(obj, "direction");
        }
      } else {
        obj["direction"] = trimmed;
      }
    }
  }

  return obj;
}

/**
 * Strict Direct MCP preprocessor for `sqlite_window_ntile` /
 * `sqlite_stats_windowNtile`.
 */
export function preprocessWindowNtileDirectParams(raw: unknown): unknown {
  const obj = preprocessWindowNtileDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  deriveDirectRowNumberTableFromOrderBy(obj);
  return obj;
}
