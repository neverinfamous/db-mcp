/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_json_validate_path` and `sqlite_json_merge`.
 *
 * [BOUNDARY] Cycle-free companion module (zero imports from `tools/`,
 * `codemode/`, or `validate-merge-preprocess.ts`). Enforces deterministic
 * literal Direct MCP input hygiene (`allowSwappedMainTemp = false`), canonical
 * key precedence (preserving blank canonical overrides), leading `WHERE` SQL
 * stripping, and strict container/prototype/cycle checks without Code Mode
 * coercions.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import { hasDirtyCoreDirectValue } from "../core/queries-direct-preprocess.js";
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

/** Documented aliases mapped into canonical `path` for `sqlite_json_validate_path`. */
export const JSON_VALIDATE_PATH_ALIASES = [
  "jsonPath",
  "json_path",
  "paths",
  "selectPath",
  "select_path",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
  "expr",
  "expression",
] as const;

/** Table aliases mapped into canonical `table` for `sqlite_json_merge`. */
export const JSON_MERGE_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

/** Schema aliases mapped into canonical `schema` for `sqlite_json_merge`. */
export const JSON_MERGE_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

/** Column aliases mapped into canonical `column` for `sqlite_json_merge`. */
export const JSON_MERGE_COLUMN_ALIASES = [
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

/** Merge payload aliases mapped into canonical `mergeData` for `sqlite_json_merge`. */
export const JSON_MERGE_DATA_ALIASES = [
  "merge_data",
  "data",
  "patch",
  "value",
  "values",
  "object",
  "json",
  "doc",
  "document",
] as const;

/** Condition aliases mapped into canonical `conditions` for `sqlite_json_merge`. */
export const JSON_MERGE_CONDITIONS_ALIASES = ["condition", "filter"] as const;

/** Raw WHERE clause aliases mapped into canonical `whereClause` for `sqlite_json_merge`. */
export const JSON_MERGE_WHERE_ALIASES = ["where", "where_clause"] as const;

/** Optimistic concurrency aliases mapped into canonical `expectedVersion` for `sqlite_json_merge`. */
export const JSON_MERGE_VERSION_ALIASES = [
  "version",
  "expected_version",
] as const;

/** Deep-merge flag aliases mapped into canonical `deep` for `sqlite_json_merge`. */
export const JSON_MERGE_DEEP_ALIASES = [
  "deepMerge",
  "deep_merge",
  "recursive",
] as const;

const VALIDATE_PATH_NULLABLE_KEYS = new Set<string>([
  "path",
  ...JSON_VALIDATE_PATH_ALIASES,
]);

const VALIDATE_PATH_CANONICAL_KEYS = new Set<string>(["path"]);

const MERGE_NULLABLE_KEYS = new Set<string>([
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "column",
  ...JSON_MERGE_COLUMN_ALIASES,
  "conditions",
  ...JSON_MERGE_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
  "deep",
  ...JSON_MERGE_DEEP_ALIASES,
  "expectedVersion",
  ...JSON_MERGE_VERSION_ALIASES,
]);

const MERGE_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "mergeData",
  "conditions",
  "whereClause",
  "deep",
  "expectedVersion",
]);

const MERGE_SCALAR_KEYS = [
  "table",
  "schema",
  "column",
  "whereClause",
  "deep",
  "expectedVersion",
] as const;

/**
 * Direct MCP registration preprocessor for `mergeData` (`JsonMergeSchema`).
 * Preserves non-record types for native Zod type errors and rejects dirty/proto
 * plain objects without emitting a Symbol (`"received symbol"`) or letting
 * `z.record` silently strip own `__proto__`.
 */
export const coerceDirectRegMergeData = (val: unknown): unknown => {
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

const copyCleanPlainRecord = (
  val: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    defineDirectProp(out, k, v);
  }
  return out;
};

const sanitizeDirectMergeDataSlot = (
  safe: Record<string, unknown>,
): boolean => {
  if (!Object.prototype.hasOwnProperty.call(safe, "mergeData")) {
    return true;
  }
  const rawData = safe["mergeData"];
  if (rawData === null || typeof rawData === "number" || typeof rawData === "boolean") {
    return true;
  }
  if (typeof rawData === "string") {
    const trimmed = rawData.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainZeroArgObject(parsed) && isRecord(parsed)) {
          if (!isSafeDirectJsonPayload(parsed)) {
            return false;
          }
          defineDirectProp(safe, "mergeData", copyCleanPlainRecord(parsed));
          return true;
        }
      } catch {
        // Malformed JSON string flows to Zod for "mergeData must be a JSON object"
      }
    }
    return true;
  }
  if (isPlainZeroArgObject(rawData) && isRecord(rawData)) {
    if (!isSafeDirectJsonPayload(rawData, new WeakSet([safe]))) {
      return false;
    }
    defineDirectProp(safe, "mergeData", copyCleanPlainRecord(rawData));
    return true;
  }
  return false;
};

const normalizeDirectMergeFilters = (safe: Record<string, unknown>): boolean => {
  promoteAliasGroupCanonicalWins(
    safe,
    "conditions",
    JSON_MERGE_CONDITIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(safe, "whereClause", ["where_clause"]);

  if (Object.prototype.hasOwnProperty.call(safe, "where")) {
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

  if (Object.prototype.hasOwnProperty.call(safe, "whereClause")) {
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

  if (Object.prototype.hasOwnProperty.call(safe, "conditions")) {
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

/**
 * [BOUNDARY] Idempotent Direct MCP preprocessor for `sqlite_json_validate_path`.
 * Rejects non-plain top-level inputs, dirty containers, cycles, Symbols, and own
 * `__proto__`/`constructor`/`prototype`, promotes documented aliases literally
 * (preserving blank canonical overrides), and trims `$`-prefixed paths.
 */
export const preprocessJsonValidatePathDirectInput = (
  rawVal: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  const safe = extractTopLevelDirectRecord(rawVal, VALIDATE_PATH_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "path", JSON_VALIDATE_PATH_ALIASES);

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["path"],
      VALIDATE_PATH_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (typeof safe["path"] === "string" && safe["path"].trim().startsWith("$")) {
    defineDirectProp(safe, "path", safe["path"].trim());
  }

  return safe;
};

/**
 * [BOUNDARY] Idempotent Direct MCP preprocessor for `sqlite_json_merge`.
 * Rejects non-plain top-level inputs, dirty containers, cycles, Symbols, and own
 * `__proto__`/`constructor`/`prototype`, promotes aliases literally with canonical
 * precedence (`allowSwappedMainTemp = false`), strips leading `WHERE` clauses, and
 * rejects Code Mode container/string/BigInt coercions.
 */
export const preprocessJsonMergeDirectInput = (
  rawVal: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  const safe = extractTopLevelDirectRecord(rawVal, MERGE_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", JSON_MERGE_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", JSON_MERGE_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "column", JSON_MERGE_COLUMN_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "mergeData", JSON_MERGE_DATA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "deep", JSON_MERGE_DEEP_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "expectedVersion",
    JSON_MERGE_VERSION_ALIASES,
  );

  for (const scalarKey of MERGE_SCALAR_KEYS) {
    if (Array.isArray(safe[scalarKey])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      MERGE_SCALAR_KEYS,
      MERGE_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "expectedVersion") &&
    typeof safe["expectedVersion"] === "number" &&
    Object.is(safe["expectedVersion"], -0)
  ) {
    defineDirectProp(safe, "expectedVersion", 0);
  }

  if (!sanitizeDirectMergeDataSlot(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (!normalizeDirectMergeFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
