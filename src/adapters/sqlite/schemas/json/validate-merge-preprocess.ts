/**
 * JSON Validate-Path & Merge Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank field
 * normalization, and alias resolution so exported MCP registration schemas
 * (`JsonValidatePathSchema`, `JsonMergeSchema`) remain pure `.strict()`
 * `ZodObject` definitions while handler validation schemas enforce full strictness.
 */

import {
  applyConditionPolymorphism,
  mergeConditionStringIntoWhereClause,
} from "../../../../utils/conditions-polymorphism.js";
import { hasExtraContainerProperties, isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceOptionalExpectedVersion,
} from "../core/upsert-and-batch-coercion.js";
import { hasSparseArrayDeep, stripLeadingWhereSql } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_DATA_ALIASES,
  JSON_MERGE_DEEP_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  JSON_VALIDATE_PATH_ALIASES,
  preprocessJsonMergeDirectInput,
  preprocessJsonValidatePathDirectInput,
} from "./validate-merge-direct-preprocess.js";
import {
  coerceJsonMergeDataRegistration,
  coerceJsonMergeDataValidation,
  coerceOptionalJsonMergeBoolean,
  extractCleanTopLevelRecord,
  isMapLike,
  isSafeCodeModeMergePayload,
  isSetLike,
  moveAliasesIntoCanonical,
  sanitizeFilterField,
  unwrapSingleStringContainer,
} from "./validate-merge-guards.js";

export {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_DATA_ALIASES,
  JSON_MERGE_DEEP_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  JSON_VALIDATE_PATH_ALIASES,
  coerceJsonMergeDataRegistration,
  coerceJsonMergeDataValidation,
  coerceOptionalJsonMergeBoolean,
  extractCleanTopLevelRecord,
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
  preprocessJsonMergeDirectInput,
  preprocessJsonValidatePathDirectInput,
  sanitizeFilterField,
  unwrapSingleStringContainer,
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_validate_path`.
 * Delegates Direct MCP (`isCodeMode = false`) to `preprocessJsonValidatePathDirectInput`.
 * In Code Mode (`isCodeMode = true`), also unwraps clean single-element containers.
 */
export const preprocessJsonValidatePathInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonValidatePathDirectInput(rawVal);
  }
  if (typeof rawVal === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const extracted = extractCleanTopLevelRecord(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const v of Object.values(extracted)) {
    if (hasSparseArrayDeep(v, new WeakSet([extracted]))) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  moveAliasesIntoCanonical(extracted, "path", JSON_VALIDATE_PATH_ALIASES);

  if (Object.hasOwn(extracted, "path")) {
    const unwrapped = unwrapSingleStringContainer(extracted["path"]);
    if (unwrapped === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    extracted["path"] = unwrapped;
    if (
      typeof extracted["path"] === "string" &&
      extracted["path"].trim().startsWith("$")
    ) {
      extracted["path"] = extracted["path"].trim();
    }
  }

  return extracted;
};

const resolveMergeTableAndStringFields = (
  extracted: Record<string, unknown>,
): boolean => {
  if (Object.hasOwn(extracted, "table")) {
    const rawTable = extracted["table"];
    const tableTuple = isSetLike(rawTable)
      ? hasExtraContainerProperties(rawTable, false) ||
        Object.getOwnPropertySymbols(rawTable).length > 0
        ? INVALID_JSON_CORE_INPUT
        : Array.from(rawTable)
      : rawTable;
    if (tableTuple === INVALID_JSON_CORE_INPUT) {
      return false;
    }
    if (
      (extracted["schema"] === undefined || extracted["schema"] === null) &&
      Array.isArray(tableTuple) &&
      tableTuple.length === 2 &&
      typeof tableTuple[0] === "string" &&
      typeof tableTuple[1] === "string"
    ) {
      if (
        hasExtraContainerProperties(tableTuple, true) ||
        Object.getOwnPropertySymbols(tableTuple).length > 0
      ) {
        return false;
      }
      extracted["schema"] = tableTuple[0];
      extracted["table"] = tableTuple[1];
    }
  }

  for (const field of ["table", "schema", "column"] as const) {
    if (Object.hasOwn(extracted, field)) {
      const unwrapped = unwrapSingleStringContainer(extracted[field]);
      if (unwrapped === INVALID_JSON_CORE_INPUT) {
        return false;
      }
      extracted[field] = unwrapped;
    }
  }

  if (extracted["schema"] === null || extracted["schema"] === undefined) {
    delete extracted["schema"];
  }
  applySchemaToTable(extracted, true);
  if (
    typeof extracted["schema"] === "string" &&
    typeof extracted["table"] === "string" &&
    extracted["table"].trim() !== ""
  ) {
    delete extracted["schema"];
  }
  return true;
};

const normalizeMergeDataPayload = (
  extracted: Record<string, unknown>,
): boolean => {
  if (!Object.hasOwn(extracted, "mergeData")) {
    return true;
  }
  const rawMergeData = extracted["mergeData"];
  if (
    rawMergeData !== undefined &&
    rawMergeData !== null &&
    typeof rawMergeData === "object" &&
    !isSafeCodeModeMergePayload(rawMergeData, new WeakSet([extracted]))
  ) {
    return false;
  }
  const coercedData = coerceJsonMergeDataValidation(rawMergeData);
  if (coercedData === INVALID_JSON_CORE_INPUT) {
    return false;
  }
  if (
    coercedData !== null &&
    typeof coercedData === "object" &&
    !isSafeCodeModeMergePayload(coercedData, new WeakSet([extracted]))
  ) {
    return false;
  }
  extracted["mergeData"] = coercedData;
  return true;
};

const normalizeMergeFilterAndOptions = (
  extracted: Record<string, unknown>,
): boolean => {
  if (extracted["conditions"] === null) delete extracted["conditions"];
  if (extracted["whereClause"] === null) delete extracted["whereClause"];
  if (Object.hasOwn(extracted, "conditions")) {
    if (
      hasDirtyConditionPayload(
        extracted["conditions"],
        new WeakSet([extracted]),
        true,
      ) ||
      hasSparseArrayDeep(extracted["conditions"])
    ) {
      return false;
    }
    const sanitizedCond = sanitizeFilterField(extracted["conditions"]);
    if (sanitizedCond === INVALID_JSON_CORE_INPUT) return false;
    extracted["conditions"] = sanitizedCond;
  }
  if (Object.hasOwn(extracted, "whereClause")) {
    if (
      hasDirtyConditionPayload(
        extracted["whereClause"],
        new WeakSet([extracted]),
        true,
      ) ||
      hasSparseArrayDeep(extracted["whereClause"])
    ) {
      return false;
    }
    const sanitizedWhere = sanitizeFilterField(extracted["whereClause"]);
    if (sanitizedWhere === INVALID_JSON_CORE_INPUT) return false;
    extracted["whereClause"] =
      typeof sanitizedWhere === "string"
        ? stripLeadingWhereSql(sanitizedWhere)
        : sanitizedWhere;
  }
  if (typeof extracted["conditions"] === "string") {
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(extracted["conditions"]);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Plain SQL expression string flows into whereClause
    }
    if (!parsedIsStructured && extracted["conditions"].trim().length > 0) {
      extracted["conditions"] = stripLeadingWhereSql(extracted["conditions"]);
    }
  }
  applyConditionPolymorphism(extracted);
  mergeConditionStringIntoWhereClause(extracted);

  if (Object.hasOwn(extracted, "deep")) {
    const rawDeep = extracted["deep"];
    if (typeof rawDeep === "object" && rawDeep !== null) return false;
    const coercedDeep = coerceOptionalJsonMergeBoolean(rawDeep);
    if (coercedDeep === undefined) delete extracted["deep"];
    else extracted["deep"] = coercedDeep;
  }
  if (Object.hasOwn(extracted, "expectedVersion")) {
    const rawVersion = extracted["expectedVersion"];
    if (rawVersion === null || rawVersion === undefined) {
      delete extracted["expectedVersion"];
    } else {
      const coercedVersion = coerceOptionalExpectedVersion(rawVersion);
      if (coercedVersion === INVALID_CORE_UPSERT_BATCH_INPUT) return false;
      extracted["expectedVersion"] = coercedVersion;
    }
  }
  return true;
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_merge`.
 * Delegates Direct MCP (`isCodeMode = false`) to `preprocessJsonMergeDirectInput`.
 * In Code Mode (`isCodeMode = true`), unpacks `[schema, table]` tuples, Maps,
 * JSON strings, single-element containers, and swapped schema/table shorthands.
 */
export const preprocessJsonMergeInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonMergeDirectInput(rawVal);
  }
  if (typeof rawVal === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const extracted = extractCleanTopLevelRecord(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveAliasesIntoCanonical(extracted, "table", JSON_MERGE_TABLE_ALIASES);
  moveAliasesIntoCanonical(extracted, "schema", JSON_MERGE_SCHEMA_ALIASES);
  moveAliasesIntoCanonical(extracted, "column", JSON_MERGE_COLUMN_ALIASES);
  moveAliasesIntoCanonical(extracted, "mergeData", JSON_MERGE_DATA_ALIASES);
  moveAliasesIntoCanonical(
    extracted,
    "conditions",
    JSON_MERGE_CONDITIONS_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "whereClause", JSON_MERGE_WHERE_ALIASES);
  moveAliasesIntoCanonical(
    extracted,
    "expectedVersion",
    JSON_MERGE_VERSION_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "deep", JSON_MERGE_DEEP_ALIASES);

  if (
    !resolveMergeTableAndStringFields(extracted) ||
    !normalizeMergeDataPayload(extracted) ||
    !normalizeMergeFilterAndOptions(extracted)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  return extracted;
};
