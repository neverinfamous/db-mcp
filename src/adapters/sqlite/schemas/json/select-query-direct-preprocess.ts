/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_select`
 * and `sqlite_json_query`.
 *
 * Cycle-free companion module (no imports from `tools/` or `codemode/`, or
 * `select-query-preprocess.ts`). Enforces deterministic literal Direct MCP input
 * hygiene (`allowSwappedMainTemp = false`), canonical key precedence (preserving
 * blank canonical overrides), leading `WHERE` SQL normalization, and strict
 * container/prototype/cycle checks without Code Mode coercions.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  hasDirtyCoreDirectValue,
} from "../core/queries-direct-preprocess.js";
import {
  defineDirectProp,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  isSafeDirectJsonPayload,
  promoteAliasGroupCanonicalWins,
  stripLeadingWhereSql,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  sanitizeDirectFilterPathsSlot,
  sanitizeDirectPathsSlot,
} from "./select-query-direct-paths.js";

export const SELECT_QUERY_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const SELECT_QUERY_SCHEMA_ALIASES = [
  "database",
  "db",
  "alias",
] as const;

export const SELECT_QUERY_COLUMN_ALIASES = [
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

export const SELECT_QUERY_CONDITIONS_ALIASES = [
  "condition",
  "filter",
] as const;

export const SELECT_QUERY_WHERE_ALIASES = [
  "where",
  "where_clause",
] as const;

export const SELECT_QUERY_LIMIT_ALIASES = [
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
] as const;

export const SELECT_QUERY_OFFSET_ALIASES = [
  "skip",
  "pageOffset",
  "page_offset",
] as const;

export const SELECT_PATHS_ALIASES = [
  "path",
  "selectPaths",
  "select_paths",
  "selectPath",
  "select_path",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "keys",
] as const;

export const QUERY_FILTER_PATHS_ALIASES = [
  "filters",
  "filter_paths",
] as const;

export const QUERY_SELECT_PATHS_ALIASES = [
  "paths",
  "path",
  "selectPath",
  "select_path",
  "select_paths",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "keys",
] as const;

const SHARED_NULLABLE_KEYS = [
  "table",
  ...SELECT_QUERY_TABLE_ALIASES,
  "schema",
  ...SELECT_QUERY_SCHEMA_ALIASES,
  "column",
  ...SELECT_QUERY_COLUMN_ALIASES,
  "conditions",
  ...SELECT_QUERY_CONDITIONS_ALIASES,
  "whereClause",
  ...SELECT_QUERY_WHERE_ALIASES,
  "limit",
  ...SELECT_QUERY_LIMIT_ALIASES,
  "offset",
  ...SELECT_QUERY_OFFSET_ALIASES,
] as const;

const SELECT_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "paths",
  ...SELECT_PATHS_ALIASES,
]);

const QUERY_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "filterPaths",
  ...QUERY_FILTER_PATHS_ALIASES,
  "selectPaths",
  ...QUERY_SELECT_PATHS_ALIASES,
]);

const SELECT_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "paths",
  "conditions",
  "whereClause",
  "limit",
  "offset",
]);

const QUERY_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "filterPaths",
  "selectPaths",
  "conditions",
  "whereClause",
  "limit",
  "offset",
]);

const SCALAR_KEYS = ["table", "schema", "column", "whereClause"] as const;

/**
 * Direct MCP registration preprocessor for `filterPaths` (`JsonQuerySchema`).
 * Preserves non-record types for native Zod type errors and rejects dirty/proto
 * plain objects without emitting a Symbol (`"received symbol"`) or letting
 * `z.record` silently strip own `__proto__`.
 */
export const coerceDirectRegFilterPaths = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return val;
  }
  if (!isSafeDirectJsonPayload(val)) {
    return false;
  }
  return val;
};

const normalizeDirectSelectQueryFilters = (
  safe: Record<string, unknown>,
): boolean => {
  promoteAliasGroupCanonicalWins(
    safe,
    "conditions",
    SELECT_QUERY_CONDITIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(safe, "whereClause", ["where_clause"]);

  if (Object.hasOwn(safe, "where")) {
    const whereVal = safe["where"];
    Reflect.deleteProperty(safe, "where");
    if (
      hasDirtyConditionPayload(whereVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(whereVal)
    ) {
      return false;
    }
    if (typeof whereVal === "string") {
      if (safe["whereClause"] === undefined) {
        defineDirectProp(safe, "whereClause", whereVal);
      }
    } else if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (safe["conditions"] === undefined) {
        defineDirectProp(safe, "conditions", whereVal);
      }
    } else if (safe["whereClause"] === undefined) {
      defineDirectProp(safe, "whereClause", whereVal);
    }
  }

  if (Object.hasOwn(safe, "whereClause")) {
    const whereClauseVal = safe["whereClause"];
    if (
      Array.isArray(whereClauseVal) ||
      hasDirtyCoreDirectValue(whereClauseVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(whereClauseVal)
    ) {
      return false;
    }
    if (typeof whereClauseVal === "string") {
      defineDirectProp(
        safe,
        "whereClause",
        stripLeadingWhereSql(whereClauseVal),
      );
    }
  }

  if (Object.hasOwn(safe, "conditions")) {
    const condVal = safe["conditions"];
    if (
      hasDirtyConditionPayload(condVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(condVal)
    ) {
      return false;
    }
    if (typeof condVal === "string") {
      let parsedIsStructured = false;
      try {
        const parsed: unknown = JSON.parse(condVal);
        parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
      } catch {
        // Non-JSON string in conditions is treated as SQL WHERE clause when unset
      }
      if (!parsedIsStructured && condVal.trim().length > 0) {
        defineDirectProp(safe, "conditions", stripLeadingWhereSql(condVal));
      }
      mergeConditionStringIntoWhereClause(safe);
    }
  }

  return true;
};

const preprocessSelectOrQueryDirectInput = (
  rawVal: unknown,
  isQuery: boolean,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  const safe = extractTopLevelDirectRecord(
    rawVal,
    isQuery ? QUERY_NULLABLE_KEYS : SELECT_NULLABLE_KEYS,
  );
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", SELECT_QUERY_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", SELECT_QUERY_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "column", SELECT_QUERY_COLUMN_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "limit", SELECT_QUERY_LIMIT_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "offset", SELECT_QUERY_OFFSET_ALIASES);
  if (isQuery) {
    promoteAliasGroupCanonicalWins(
      safe,
      "filterPaths",
      QUERY_FILTER_PATHS_ALIASES,
    );
    promoteAliasGroupCanonicalWins(
      safe,
      "selectPaths",
      QUERY_SELECT_PATHS_ALIASES,
    );
  } else {
    promoteAliasGroupCanonicalWins(safe, "paths", SELECT_PATHS_ALIASES);
  }

  for (const sk of SCALAR_KEYS) {
    if (Array.isArray(safe[sk])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!normalizeDirectSelectQueryFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "whereClause", "limit", "offset"],
      isQuery ? QUERY_CANONICAL_KEYS : SELECT_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const intKey of ["limit", "offset"] as const) {
    if (Object.hasOwn(safe, intKey)) {
      const numVal = safe[intKey];
      if (
        typeof numVal === "object" ||
        typeof numVal === "boolean" ||
        typeof numVal === "bigint"
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (typeof numVal === "number" && Object.is(numVal, -0)) {
        defineDirectProp(safe, intKey, 0);
      }
    }
  }

  if (!sanitizeDirectPathsSlot(safe, isQuery ? "selectPaths" : "paths")) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (isQuery && !sanitizeDirectFilterPathsSlot(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};

/** Direct MCP preprocessor for `sqlite_json_select`. */
export const preprocessJsonSelectDirectInput = (
  rawParams: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  preprocessSelectOrQueryDirectInput(rawParams, false);

/** Direct MCP preprocessor for `sqlite_json_query`. */
export const preprocessJsonQueryDirectInput = (
  rawParams: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  preprocessSelectOrQueryDirectInput(rawParams, true);
