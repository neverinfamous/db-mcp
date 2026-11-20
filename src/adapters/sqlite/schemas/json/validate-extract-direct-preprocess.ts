/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_valid`
 * and `sqlite_json_extract`.
 *
 * Cycle-free companion module (no imports from `tools/` or `codemode/`).
 * Enforces deterministic literal Direct MCP input hygiene (`allowSwappedMainTemp = false`),
 * canonical key precedence (preserving blank canonical overrides), and strict
 * container/prototype/cycle checks.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  coerceDirectJsonConditionsReg,
  defineDirectProp,
  directJsonNullToUndefined,
  directJsonNumberReg,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  promoteAliasGroupCanonicalWins,
  stripLeadingWhereSql,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

export {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
};

const VALIDATE_JSON_ALIAS_KEYS = [
  "data",
  "value",
  "text",
  "str",
  "input",
  "doc",
  "document",
] as const;

const VALIDATE_JSON_CANONICAL_KEYS = new Set<string>(["json"]);

const EXTRACT_TABLE_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

const EXTRACT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;

const EXTRACT_COLUMN_KEYS = [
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

const EXTRACT_PATH_KEYS = [
  "path",
  "jsonPath",
  "json_path",
  "selectPath",
  "select_path",
  "selectPaths",
  "select_paths",
  "paths",
  "expr",
  "expression",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
] as const;

const EXTRACT_CONDITION_KEYS = ["conditions", "condition", "filter"] as const;
const EXTRACT_WHERE_KEYS = ["whereClause", "where_clause", "where"] as const;
const EXTRACT_LIMIT_KEYS = [
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
] as const;
const EXTRACT_OFFSET_KEYS = [
  "offset",
  "skip",
  "pageOffset",
  "page_offset",
] as const;

const EXTRACT_NULLABLE_KEYS = new Set<string>([
  ...EXTRACT_TABLE_KEYS,
  ...EXTRACT_SCHEMA_KEYS,
  ...EXTRACT_COLUMN_KEYS,
  ...EXTRACT_PATH_KEYS,
  ...EXTRACT_CONDITION_KEYS,
  ...EXTRACT_WHERE_KEYS,
  ...EXTRACT_LIMIT_KEYS,
  ...EXTRACT_OFFSET_KEYS,
]);

const EXTRACT_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path",
  "conditions",
  "whereClause",
  "limit",
  "offset",
]);

/** Direct MCP preprocessor for `sqlite_json_valid`. */
export const preprocessValidateJsonDirectInput = (rawVal: unknown): unknown => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (v === undefined) {
      continue;
    }
    defineDirectProp(safe, k, v);
  }

  promoteAliasGroupCanonicalWins(safe, "json", VALIDATE_JSON_ALIAS_KEYS);

  // Reject symbols, functions, dirty containers, and cycles on any remaining unknown keys
  if (!validateDirectScalarAndUnknownKeys(safe, [], VALIDATE_JSON_CANONICAL_KEYS)) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};

const normalizeDirectExtractFilters = (
  safe: Record<string, unknown>,
): boolean => {
  promoteAliasGroupCanonicalWins(safe, "conditions", EXTRACT_CONDITION_KEYS);
  promoteAliasGroupCanonicalWins(safe, "whereClause", EXTRACT_WHERE_KEYS);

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

/** Direct MCP preprocessor for `sqlite_json_extract`. */
export const preprocessJsonExtractDirectInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, EXTRACT_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", EXTRACT_TABLE_KEYS);
  promoteAliasGroupCanonicalWins(safe, "schema", EXTRACT_SCHEMA_KEYS);
  promoteAliasGroupCanonicalWins(safe, "column", EXTRACT_COLUMN_KEYS);
  promoteAliasGroupCanonicalWins(safe, "path", EXTRACT_PATH_KEYS);
  promoteAliasGroupCanonicalWins(safe, "limit", EXTRACT_LIMIT_KEYS);
  promoteAliasGroupCanonicalWins(safe, "offset", EXTRACT_OFFSET_KEYS);

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "path", "limit", "offset"],
      EXTRACT_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "limit") &&
    typeof safe["limit"] === "number" &&
    Object.is(safe["limit"], -0)
  ) {
    defineDirectProp(safe, "limit", 0);
  }
  if (
    Object.prototype.hasOwnProperty.call(safe, "offset") &&
    typeof safe["offset"] === "number" &&
    Object.is(safe["offset"], -0)
  ) {
    defineDirectProp(safe, "offset", 0);
  }

  if (!normalizeDirectExtractFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    typeof safe["path"] === "string" &&
    safe["path"].trim().startsWith("$")
  ) {
    defineDirectProp(safe, "path", safe["path"].trim());
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
