/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Cycle-free Direct MCP preprocessor (no imports from `codemode/` or `tools/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Array`/`Set`/`Map`), Symbols, own `__proto__`,
 * and undocumented `snake_case` aliases, and resolves documented registration
 * aliases literally without Code Mode coercions.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliases,
  splitDottedRef,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";

const GROUP_BY_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "valueColumn",
  "column",
  "columnName",
  "col",
  "field",
  "targetColumn",
  "groupByColumn",
  "groupBy",
  "groupColumn",
  "by",
  "group",
  "stat",
  "statistic",
  "agg",
  "aggregate",
  "aggregation",
  "operation",
  "fn",
  "func",
  "orderBy",
  "sort",
  "sortBy",
  "orderDirection",
  "direction",
  "order",
  "sortOrder",
  "dir",
  "limit",
  "maxGroups",
  "maxResults",
  "maxRows",
  "max",
  "n",
  "top",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const HISTOGRAM_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "buckets",
  "numBuckets",
  "bins",
  "nbins",
  "bucketCount",
  "binCount",
  "tiles",
  "groups",
  "n",
  "count",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const GROUP_BY_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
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

const HISTOGRAM_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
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

const DIRECT_TABLE_KEYS = ["table", "tableName", "tbl", "name"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_COL_KEYS = [
  "valueColumn",
  "column",
  "columnName",
  "col",
  "field",
  "targetColumn",
] as const;
const DIRECT_GROUP_KEYS = [
  "groupByColumn",
  "groupBy",
  "groupColumn",
  "by",
  "group",
] as const;

function stripBlankGroupByAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
  stripBlankGroup(rec, "valueColumn", [
    "column",
    "columnName",
    "col",
    "field",
    "targetColumn",
  ]);
  stripBlankGroup(rec, "groupByColumn", ["groupBy", "groupColumn", "by", "group"]);
  stripBlankGroup(rec, "stat", [
    "statistic",
    "agg",
    "aggregate",
    "aggregation",
    "operation",
    "fn",
    "func",
  ]);
  stripBlankGroup(rec, "orderBy", ["sortBy"]);
  stripBlankGroup(rec, "orderDirection", ["direction", "sortOrder", "dir"]);
}

function stripBlankHistogramAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
  stripBlankGroup(rec, "column", [
    "columnName",
    "col",
    "field",
    "valueColumn",
    "targetColumn",
  ]);
}

function isUnsetValue(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "")
  );
}

function disambiguateDirectSortAndOrder(obj: Record<string, unknown>): void {
  for (const key of ["sort", "order"] as const) {
    const val = obj[key];
    if (val === "asc" || val === "desc") {
      if (
        isUnsetValue(obj["orderDirection"]) &&
        isUnsetValue(obj["direction"]) &&
        isUnsetValue(obj["sortOrder"]) &&
        isUnsetValue(obj["dir"])
      ) {
        obj["orderDirection"] = val;
        Reflect.deleteProperty(obj, key);
      }
    } else if (val === "value" || val === "group") {
      if (isUnsetValue(obj["orderBy"]) && isUnsetValue(obj["sortBy"])) {
        obj["orderBy"] = val;
        Reflect.deleteProperty(obj, key);
      }
    }
  }
}

/** Extract raw omitted-table dotted column hints for Direct MCP multi-dot resolution. */
export function extractDirectDottedColumnContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedValueCol: string | undefined;
  dottedGroupCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedValueCol: undefined,
      dottedGroupCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  const valCol = pickString(DIRECT_COL_KEYS);
  const grpCol = pickString(DIRECT_GROUP_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedValueCol: valCol?.includes(".") === true ? valCol : undefined,
    dottedGroupCol: grpCol?.includes(".") === true ? grpCol : undefined,
  };
}

/** Direct MCP preprocessor for `sqlite_stats_group_by`. */
export function preprocessGroupByStatsDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of GROUP_BY_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankGroupByAliases(obj);
  disambiguateDirectSortAndOrder(obj);
  resolveDirectAliases(obj, GROUP_BY_DIRECT_ALIAS_MAP);
  stripBlankGroupByAliases(obj);
  normalizeWherePolymorphism(obj);

  // Derive table from qualified column only when `table` was genuinely omitted
  if (obj["table"] === undefined) {
    if (typeof obj["valueColumn"] === "string") {
      const split =
        splitDottedRef(obj["valueColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["valueColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["valueColumn"] = split.column;
      }
    }
    if (obj["table"] === undefined && typeof obj["groupByColumn"] === "string") {
      const split =
        splitDottedRef(obj["groupByColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["groupByColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["groupByColumn"] = split.column;
      }
    }
  }

  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_histogram`. */
export function preprocessHistogramDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of HISTOGRAM_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankHistogramAliases(obj);
  resolveDirectAliases(obj, HISTOGRAM_DIRECT_ALIAS_MAP);
  stripBlankHistogramAliases(obj);
  normalizeWherePolymorphism(obj);

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}
