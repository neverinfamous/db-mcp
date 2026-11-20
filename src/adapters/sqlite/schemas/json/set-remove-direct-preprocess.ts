/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_set`,
 * `sqlite_json_remove`, and `sqlite_json_array_append`.
 *
 * Cycle-free companion module (no imports from `tools/` or `codemode/`).
 * Enforces deterministic literal Direct MCP input hygiene (`allowSwappedMainTemp = false`),
 * canonical key precedence (preserving blank canonical overrides), and strict
 * container/prototype/cycle checks without Code Mode coercions.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../../../../utils/validate-json-path.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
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

const TABLE_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

const SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;

const COLUMN_KEYS = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

const PATH_KEYS = [
  "path",
  "jsonPath",
  "json_path",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
] as const;

const SET_VALUE_KEYS = ["value", "newValue", "new_value", "data"] as const;
const APPEND_VALUE_KEYS = [...SET_VALUE_KEYS, "item", "element"] as const;
const APPEND_PATH_KEYS = [...PATH_KEYS, "paths"] as const;
const SET_SETS_KEYS = ["sets", "set", "updates", "entries"] as const;
const REMOVE_PATHS_KEYS = ["paths", "jsonPaths", "json_paths", "keys"] as const;
const CONDITION_KEYS = ["conditions", "condition", "filter"] as const;
const WHERE_KEYS = ["whereClause", "where_clause", "where"] as const;
const VERSION_KEYS = [
  "expectedVersion",
  "expected_version",
  "version",
] as const;

const SHARED_NULLABLE_KEYS = [
  ...TABLE_KEYS,
  ...SCHEMA_KEYS,
  ...COLUMN_KEYS,
  ...PATH_KEYS,
  ...CONDITION_KEYS,
  ...WHERE_KEYS,
  ...VERSION_KEYS,
] as const;

const SET_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  ...SET_SETS_KEYS,
]);

const APPEND_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "paths",
]);

const REMOVE_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  ...REMOVE_PATHS_KEYS,
]);

const SET_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path",
  "value",
  "sets",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

const APPEND_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path",
  "value",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

const REMOVE_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path",
  "paths",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

const trimDollarPath = (val: unknown): unknown =>
  typeof val === "string" && val.trim().startsWith("$") ? val.trim() : val;

const normalizeDirectFilters = (safe: Record<string, unknown>): boolean => {
  promoteAliasGroupCanonicalWins(safe, "conditions", ["condition", "filter"]);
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

const prepareDirectBase = (
  rawVal: unknown,
  nullableKeys: ReadonlySet<string>,
  canonicalKeys: ReadonlySet<string>,
  extraPromotions: (safe: Record<string, unknown>) => void,
  pathKeys: readonly string[] = PATH_KEYS,
): Record<string, unknown> | null => {
  const safe = extractTopLevelDirectRecord(rawVal, nullableKeys);
  if (typeof safe === "symbol") {
    return null;
  }

  promoteAliasGroupCanonicalWins(safe, "table", TABLE_KEYS);
  promoteAliasGroupCanonicalWins(safe, "schema", SCHEMA_KEYS);
  promoteAliasGroupCanonicalWins(safe, "column", COLUMN_KEYS);
  promoteAliasGroupCanonicalWins(safe, "path", pathKeys);
  promoteAliasGroupCanonicalWins(safe, "expectedVersion", VERSION_KEYS);
  extraPromotions(safe);

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "path"],
      canonicalKeys,
    )
  ) {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(safe, "expectedVersion")) {
    const ver = safe["expectedVersion"];
    if (typeof ver === "bigint" || typeof ver === "object") {
      return null;
    }
    if (typeof ver === "number" && Object.is(ver, -0)) {
      defineDirectProp(safe, "expectedVersion", 0);
    }
  }

  if (!normalizeDirectFilters(safe)) {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(safe, "path")) {
    defineDirectProp(safe, "path", trimDollarPath(safe["path"]));
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};

const sanitizeDirectSetItem = (
  item: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (
    typeof item === "symbol" ||
    typeof item === "function" ||
    typeof item === "bigint"
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (item === null || typeof item !== "object") {
    return item;
  }
  if (
    seen.has(item) ||
    !isPlainZeroArgObject(item) ||
    !isRecord(item) ||
    hasForbiddenCoreOwnKeys(item)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  seen.add(item);
  const cleanItem: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      seen.delete(item);
      return INVALID_JSON_CORE_INPUT;
    }
    if (v === undefined) {
      continue;
    }
    if (k === "value") {
      if (!isSafeDirectJsonPayload(v, seen)) {
        seen.delete(item);
        return INVALID_JSON_CORE_INPUT;
      }
      defineDirectProp(cleanItem, "value", v);
    } else if (k === "path") {
      if (
        hasDirtyCoreDirectValue(v, seen, false) ||
        hasSparseArrayDeep(v, new WeakSet())
      ) {
        seen.delete(item);
        return INVALID_JSON_CORE_INPUT;
      }
      defineDirectProp(cleanItem, "path", trimDollarPath(v));
    } else {
      if (
        hasDirtyCoreDirectValue(v, seen, false) ||
        hasSparseArrayDeep(v, new WeakSet())
      ) {
        seen.delete(item);
        return INVALID_JSON_CORE_INPUT;
      }
      defineDirectProp(cleanItem, k, v);
    }
  }
  seen.delete(item);
  return cleanItem;
};

const sanitizeDirectSetItems = (
  safe: Record<string, unknown>,
  rawSets: unknown,
): boolean => {
  if (!Array.isArray(rawSets)) {
    return !hasDirtyCoreDirectValue(rawSets, new WeakSet([safe]), false);
  }
  if (
    hasExtraContainerProperties(rawSets, true) ||
    hasForbiddenCoreOwnKeys(rawSets) ||
    hasSparseArrayDeep(rawSets, new WeakSet())
  ) {
    return false;
  }
  const seen = new WeakSet([safe, rawSets]);
  const cleanSets: unknown[] = [];
  for (const item of rawSets) {
    const cleanItem = sanitizeDirectSetItem(item, seen);
    if (cleanItem === INVALID_JSON_CORE_INPUT) {
      return false;
    }
    cleanSets.push(cleanItem);
  }
  defineDirectProp(safe, "sets", cleanSets);
  return true;
};

const sanitizeDirectRemovePaths = (
  safe: Record<string, unknown>,
  rawPaths: unknown,
): boolean => {
  if (typeof rawPaths === "string") {
    const trimmed = rawPaths.trim();
    const parts =
      trimmed.length === 0
        ? []
        : splitTopLevelCommaPaths(trimmed)
            .filter((s) => s.length > 0)
            .map((s) => trimDollarPath(s));
    defineDirectProp(safe, "paths", parts);
    return true;
  }
  if (!Array.isArray(rawPaths)) {
    return !hasDirtyCoreDirectValue(rawPaths, new WeakSet([safe]), false);
  }
  if (
    hasExtraContainerProperties(rawPaths, true) ||
    hasForbiddenCoreOwnKeys(rawPaths) ||
    hasSparseArrayDeep(rawPaths, new WeakSet())
  ) {
    return false;
  }
  const seen = new WeakSet([safe, rawPaths]);
  const cleanPaths: unknown[] = [];
  for (const item of rawPaths) {
    if (
      typeof item === "symbol" ||
      typeof item === "function" ||
      typeof item === "bigint" ||
      hasDirtyCoreDirectValue(item, seen, false)
    ) {
      return false;
    }
    cleanPaths.push(trimDollarPath(item));
  }
  defineDirectProp(safe, "paths", cleanPaths);
  return true;
};

/** Direct MCP preprocessor for `sqlite_json_set`. */
export const preprocessJsonSetDirectInput = (rawVal: unknown): unknown => {
  const safe = prepareDirectBase(rawVal, SET_NULLABLE_KEYS, SET_CANONICAL_KEYS, (s) => {
    promoteAliasGroupCanonicalWins(s, "value", SET_VALUE_KEYS);
    promoteAliasGroupCanonicalWins(s, "sets", SET_SETS_KEYS);
  });
  if (safe === null) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "value") &&
    !isSafeDirectJsonPayload(safe["value"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "sets") &&
    !sanitizeDirectSetItems(safe, safe["sets"])
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};

/** Direct MCP preprocessor for `sqlite_json_remove`. */
export const preprocessJsonRemoveDirectInput = (rawVal: unknown): unknown => {
  const safe = prepareDirectBase(
    rawVal,
    REMOVE_NULLABLE_KEYS,
    REMOVE_CANONICAL_KEYS,
    (s) => {
      promoteAliasGroupCanonicalWins(s, "paths", REMOVE_PATHS_KEYS);
    },
  );
  if (safe === null) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "paths") &&
    !sanitizeDirectRemovePaths(safe, safe["paths"])
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};

/** Direct MCP preprocessor for `sqlite_json_array_append`. */
export const preprocessJsonArrayAppendDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = prepareDirectBase(
    rawVal,
    APPEND_NULLABLE_KEYS,
    APPEND_CANONICAL_KEYS,
    (s) => {
      promoteAliasGroupCanonicalWins(s, "value", APPEND_VALUE_KEYS);
    },
    APPEND_PATH_KEYS,
  );
  if (safe === null) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "value") &&
    !isSafeDirectJsonPayload(safe["value"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};
