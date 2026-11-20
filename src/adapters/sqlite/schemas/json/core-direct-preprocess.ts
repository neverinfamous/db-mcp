/**
 * Direct MCP Input Preprocessing for `sqlite_json_insert` and `sqlite_json_update`.
 *
 * Cycle-free companion module (no imports from `tools/` or `codemode/`).
 * Enforces deterministic literal Direct MCP input hygiene (`allowSwappedMainTemp = false`),
 * canonical key precedence (rejecting blank canonical overrides), and strict payload checks.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import { hasDirtyCoreDirectValue } from "../core/queries-direct-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceDirectJsonConditionsReg,
  defineDirectProp,
  directJsonNullToUndefined,
  directJsonNumberReg,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  isSafeDirectJsonPayload,
  isSafeDirectOtherColumns,
  promoteAliasGroupCanonicalWins,
  stripLeadingWhereSql,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";

export {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
};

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

const INSERT_DATA_KEYS = ["data", "value", "json", "document", "doc"] as const;

const INSERT_OTHER_COLS_KEYS = [
  "otherColumns",
  "other_columns",
  "additionalColumns",
  "additional_columns",
  "extraColumns",
  "extra_columns",
] as const;

const UPDATE_PATH_KEYS = [
  "path",
  "jsonPath",
  "json_path",
  "paths",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
] as const;

const UPDATE_VALUE_KEYS = ["value", "newValue", "new_value", "data"] as const;
const UPDATE_CONDITION_KEYS = ["conditions", "condition", "filter"] as const;
const UPDATE_WHERE_KEYS = ["whereClause", "where_clause", "where"] as const;
const UPDATE_VERSION_KEYS = [
  "expectedVersion",
  "expected_version",
  "version",
] as const;

const INSERT_NULLABLE_KEYS = new Set<string>([
  ...TABLE_KEYS,
  ...SCHEMA_KEYS,
  ...COLUMN_KEYS,
  ...INSERT_OTHER_COLS_KEYS,
]);

const UPDATE_NULLABLE_KEYS = new Set<string>([
  ...TABLE_KEYS,
  ...SCHEMA_KEYS,
  ...COLUMN_KEYS,
  ...UPDATE_PATH_KEYS,
  ...UPDATE_CONDITION_KEYS,
  ...UPDATE_WHERE_KEYS,
  ...UPDATE_VERSION_KEYS,
]);

const INSERT_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "data",
  "otherColumns",
]);

const UPDATE_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "path",
  "value",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

/** Direct MCP preprocessor for `sqlite_json_insert`. */
export const preprocessJsonInsertDirectInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, INSERT_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", TABLE_KEYS);
  promoteAliasGroupCanonicalWins(safe, "schema", SCHEMA_KEYS);
  promoteAliasGroupCanonicalWins(safe, "column", COLUMN_KEYS);
  promoteAliasGroupCanonicalWins(safe, "data", INSERT_DATA_KEYS);
  promoteAliasGroupCanonicalWins(safe, "otherColumns", INSERT_OTHER_COLS_KEYS);

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column"],
      INSERT_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "data") &&
    !isSafeDirectJsonPayload(safe["data"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "otherColumns") &&
    !isSafeDirectOtherColumns(safe["otherColumns"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};

const normalizeDirectUpdateFilters = (
  safe: Record<string, unknown>,
): boolean => {
  promoteAliasGroupCanonicalWins(safe, "conditions", [
    "condition",
    "filter",
  ]);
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
      if (!parsedIsStructured && safe["whereClause"] === undefined) {
        defineDirectProp(safe, "whereClause", condVal);
        Reflect.deleteProperty(safe, "conditions");
      }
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

  return true;
};

/** Direct MCP preprocessor for `sqlite_json_update`. */
export const preprocessJsonUpdateDirectInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, UPDATE_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", TABLE_KEYS);
  promoteAliasGroupCanonicalWins(safe, "schema", SCHEMA_KEYS);
  promoteAliasGroupCanonicalWins(safe, "column", COLUMN_KEYS);
  promoteAliasGroupCanonicalWins(safe, "path", UPDATE_PATH_KEYS);
  promoteAliasGroupCanonicalWins(safe, "value", UPDATE_VALUE_KEYS);
  promoteAliasGroupCanonicalWins(
    safe,
    "expectedVersion",
    UPDATE_VERSION_KEYS,
  );

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "path"],
      UPDATE_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (typeof safe["path"] === "string" && safe["path"].trim().startsWith("$")) {
    defineDirectProp(safe, "path", safe["path"].trim());
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "value") &&
    !isSafeDirectJsonPayload(safe["value"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (Object.prototype.hasOwnProperty.call(safe, "expectedVersion")) {
    const ver = safe["expectedVersion"];
    if (typeof ver === "bigint" || typeof ver === "object") {
      return INVALID_JSON_CORE_INPUT;
    }
    if (typeof ver === "number" && Object.is(ver, -0)) {
      defineDirectProp(safe, "expectedVersion", 0);
    }
  }

  if (!normalizeDirectUpdateFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
