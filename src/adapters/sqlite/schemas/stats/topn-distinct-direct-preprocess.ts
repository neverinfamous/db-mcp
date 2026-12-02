/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Cycle-free Direct MCP preprocessor (no imports from `codemode/` or `tools/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Array`/`Set`/`Map`), Symbols, own `__proto__`,
 * undocumented `snake_case` aliases, and scalar/string coercions, and resolves
 * documented registration aliases literally.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  splitDottedRef,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";

const SHARED_SINGLE_COL_NULLABLE_FIELDS = [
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
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const TOP_N_DIRECT_NULLABLE_FIELDS = [
  ...SHARED_SINGLE_COL_NULLABLE_FIELDS,
  "n",
  "limit",
  "top",
  "count",
  "max",
  "maxResults",
  "maxRows",
  "orderDirection",
  "direction",
  "order",
  "sort",
  "sortOrder",
  "sortDirection",
  "dir",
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

const DISTINCT_DIRECT_NULLABLE_FIELDS = [
  ...SHARED_SINGLE_COL_NULLABLE_FIELDS,
  "limit",
  "n",
  "top",
  "count",
  "max",
  "maxResults",
  "maxRows",
] as const;

const SHARED_DIRECT_TABLE_COL_ALIAS_MAP: Readonly<Record<string, string>> = {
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
};

const TOP_N_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_COL_ALIAS_MAP,
  limit: "n",
  top: "n",
  count: "n",
  max: "n",
  maxResults: "n",
  maxRows: "n",
  direction: "orderDirection",
  order: "orderDirection",
  sort: "orderDirection",
  sortOrder: "orderDirection",
  sortDirection: "orderDirection",
  dir: "orderDirection",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
};

const DISTINCT_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_COL_ALIAS_MAP,
  n: "limit",
  top: "limit",
  count: "limit",
  max: "limit",
  maxResults: "limit",
  maxRows: "limit",
};

const DIRECT_TABLE_KEYS = ["table", "tableName", "tbl", "name"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_COL_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

function stripBlankSingleColAliases(rec: Record<string, unknown>): void {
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

function extractDirectSingleColDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    const canonKey = keys[0];
    if (
      canonKey !== undefined &&
      raw[canonKey] !== undefined &&
      raw[canonKey] !== null
    ) {
      const canonVal = raw[canonKey];
      return typeof canonVal === "string" && canonVal.trim() !== ""
        ? canonVal
        : undefined;
    }
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  const col = pickString(DIRECT_COL_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_top_n`. */
export function extractDirectTopNDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  return extractDirectSingleColDottedContext(raw);
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_distinct`. */
export function extractDirectDistinctDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  return extractDirectSingleColDottedContext(raw);
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_frequency`. */
export function extractDirectFrequencyDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  return extractDirectSingleColDottedContext(raw);
}

function preprocessSingleColDirect(
  raw: unknown,
  nullableFields: readonly string[],
  aliasMap: Readonly<Record<string, string>>,
): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of nullableFields) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankSingleColAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, aliasMap);
  stripBlankSingleColAliases(obj);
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

/** Direct MCP preprocessor for `sqlite_stats_top_n`. */
export function preprocessTopNDirectParams(raw: unknown): unknown {
  return preprocessSingleColDirect(
    raw,
    TOP_N_DIRECT_NULLABLE_FIELDS,
    TOP_N_DIRECT_ALIAS_MAP,
  );
}

/** Direct MCP preprocessor for `sqlite_stats_distinct`. */
export function preprocessDistinctDirectParams(raw: unknown): unknown {
  return preprocessSingleColDirect(
    raw,
    DISTINCT_DIRECT_NULLABLE_FIELDS,
    DISTINCT_DIRECT_ALIAS_MAP,
  );
}

/** Direct MCP preprocessor for `sqlite_stats_frequency`. */
export function preprocessFrequencyDirectParams(raw: unknown): unknown {
  return preprocessSingleColDirect(
    raw,
    DISTINCT_DIRECT_NULLABLE_FIELDS,
    DISTINCT_DIRECT_ALIAS_MAP,
  );
}
