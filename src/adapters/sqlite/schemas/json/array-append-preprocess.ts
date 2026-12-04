/**
 * Dual-Schema preprocessing and container sanitization for
 * `sqlite_json_array_append` (and shared clean tuple/Map unwrapping for
 * `sqlite_json_array_append` and `sqlite_json_keys`).
 */

import { resolveConditionsPolymorphism } from "../../../../utils/conditions-polymorphism.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSON_SET_PATH_ALIASES,
  JSON_SET_VALUE_ALIASES,
  isDirtySequence,
  movePayloadAliasesPreservingNull,
  normalizeCleanPathContainer,
  normalizeSharedSetRemoveFields,
  trimDollarString,
} from "./set-remove-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  extractCleanTopLevelRecord,
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
  sanitizeFilterField,
} from "./validate-merge-preprocess.js";

/** JSON path aliases mapped into canonical `path` for `sqlite_json_array_append`. */
export const JSON_ARRAY_APPEND_PATH_ALIASES = [
  ...JSON_SET_PATH_ALIASES,
  "paths",
] as const;

/** Value aliases mapped into canonical `value` for `sqlite_json_array_append` (preserving JSON `null`). */
export const JSON_ARRAY_APPEND_VALUE_ALIASES = [
  ...JSON_SET_VALUE_ALIASES,
  "item",
  "element",
] as const;

const DIRECT_JSON_SCALAR_KEYS = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
  "path",
  "jsonPath",
  "json_path",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
  "selectPath",
  "select_path",
  "selectPaths",
  "select_paths",
  "paths",
  "expr",
  "expression",
  "whereClause",
  "where_clause",
]);

const DIRECT_JSON_CONDITION_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

/**
 * [BOUNDARY] Reject Code-Mode-only `Array`/`Set`/`Map` container shorthands
 * on scalar string or filter fields during Direct MCP calls.
 */
export const hasDisallowedDirectJsonContainerInputs = (
  rawVal: unknown,
): boolean => {
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return false;
  }
  for (const [k, v] of Object.entries(rawVal)) {
    if (v === undefined || v === null) {
      continue;
    }
    if (DIRECT_JSON_SCALAR_KEYS.has(k)) {
      if (Array.isArray(v) || isSetLike(v) || isMapLike(v)) {
        return true;
      }
    } else if (DIRECT_JSON_CONDITION_KEYS.has(k)) {
      if (
        isSetLike(v) ||
        isMapLike(v) ||
        (Array.isArray(v) && v.some(isMapLike))
      ) {
        return true;
      }
    }
  }
  return false;
};

const isCleanWrappedSingleElement = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (val === null || typeof val !== "object") {
    return true;
  }
  if (seen.has(val)) {
    return false;
  }
  if (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.hasOwn(val, "__proto__")
  ) {
    return false;
  }
  if (isDisallowedValueObject(val)) {
    return false;
  }
  if (Array.isArray(val) || isSetLike(val)) {
    if (isDirtySequence(val)) {
      return false;
    }
    const items = Array.isArray(val) ? val : Array.from(val);
    if (items.length === 1) {
      seen.add(val);
      const ok = isCleanWrappedSingleElement(items[0], seen);
      seen.delete(val);
      return ok;
    }
    return true;
  }
  if (isMapLike(val)) {
    return typeof extractSafeMapRecord(val) !== "symbol";
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return typeof copySafePlainRecord(val) !== "symbol";
  }
  return false;
};

const hasDirtyNestedContainers = (items: readonly unknown[]): boolean => {
  for (const item of items) {
    if (Array.isArray(item) || isSetLike(item)) {
      if (isDirtySequence(item)) {
        return true;
      }
    } else if (isMapLike(item)) {
      if (typeof extractSafeMapRecord(item) === "symbol") {
        return true;
      }
    }
  }
  return false;
};

export type JsonTupleNormalizer = (
  params: unknown,
  methodName: string,
) => unknown;

type JsonTupleMethodName =
  | "select"
  | "query"
  | "arrayAppend"
  | "keys"
  | "each"
  | "groupArray"
  | "groupObject"
  | "diff"
  | "jsonbConvert"
  | "storageInfo"
  | "normalizeColumn"
  | "securityScan";

const unwrapCleanSingleItem = (
  single: unknown,
  methodName: JsonTupleMethodName,
  tupleNormalizer?: JsonTupleNormalizer,
): unknown => {
  if (isMapLike(single)) {
    const safeMap = extractSafeMapRecord(single);
    return typeof safeMap === "symbol" ? INVALID_JSON_CORE_INPUT : safeMap;
  }
  if (Array.isArray(single) || isSetLike(single)) {
    return unwrapCleanJsonTupleOrMap(single, methodName, tupleNormalizer);
  }
  if (isPlainZeroArgObject(single) && isRecord(single)) {
    const safeObj = copySafePlainRecord(single);
    return typeof safeObj === "symbol" ? INVALID_JSON_CORE_INPUT : safeObj;
  }
  return { table: single };
};

/**
 * [BOUNDARY] Safely unwrap clean positional Array/Set tuples, Maps, and
 * single-key `{ table: Array | Set | Map }` wrappers before schema preprocessing,
 * returning `INVALID_JSON_CORE_INPUT` on dirty containers or own `__proto__`.
 */
export const unwrapCleanJsonTupleOrMap = (
  rawVal: unknown,
  methodName: JsonTupleMethodName,
  tupleNormalizer?: JsonTupleNormalizer,
): unknown => {
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    Object.getOwnPropertySymbols(rawVal).length > 0 ||
    Object.hasOwn(rawVal, "__proto__")
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (isMapLike(rawVal)) {
    const safeMap = extractSafeMapRecord(rawVal);
    return typeof safeMap === "symbol" ? INVALID_JSON_CORE_INPUT : safeMap;
  }
  if (Array.isArray(rawVal) || isSetLike(rawVal)) {
    if (isDirtySequence(rawVal)) {
      return INVALID_JSON_CORE_INPUT;
    }
    const items = Array.isArray(rawVal) ? rawVal : Array.from(rawVal);
    if (items.length === 0) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (items.length === 1) {
      return isCleanWrappedSingleElement(items[0])
        ? unwrapCleanSingleItem(items[0], methodName, tupleNormalizer)
        : INVALID_JSON_CORE_INPUT;
    }
    if (hasDirtyNestedContainers(items)) {
      return INVALID_JSON_CORE_INPUT;
    }
    return tupleNormalizer !== undefined
      ? tupleNormalizer(items, methodName)
      : INVALID_JSON_CORE_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return rawVal;
  }
  const safe = copySafePlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const keys = Object.keys(safe);
  if (keys.length === 1 && keys[0] === "table") {
    const tblVal = safe["table"];
    if (isMapLike(tblVal)) {
      const safeMap = extractSafeMapRecord(tblVal);
      return typeof safeMap === "symbol" ? INVALID_JSON_CORE_INPUT : safeMap;
    }
    if (Array.isArray(tblVal) || isSetLike(tblVal)) {
      if (isDirtySequence(tblVal)) {
        return INVALID_JSON_CORE_INPUT;
      }
      const items = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (items.length === 0) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (items.length === 1) {
        return isCleanWrappedSingleElement(items[0])
          ? unwrapCleanSingleItem(items[0], methodName, tupleNormalizer)
          : INVALID_JSON_CORE_INPUT;
      }
      if (hasDirtyNestedContainers(items)) {
        return INVALID_JSON_CORE_INPUT;
      }
      return tupleNormalizer !== undefined
        ? tupleNormalizer(items, methodName)
        : INVALID_JSON_CORE_INPUT;
    }
  }
  return safe;
};

const normalizeArrayAppendFilters = (
  extracted: Record<string, unknown>,
  isCodeMode: boolean,
): boolean => {
  moveAliasesIntoCanonical(
    extracted,
    "conditions",
    JSON_MERGE_CONDITIONS_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "whereClause", JSON_MERGE_WHERE_ALIASES);

  for (const filterKey of ["conditions", "whereClause"] as const) {
    if (!Object.hasOwn(extracted, filterKey)) continue;
    const rawFilter = extracted[filterKey];
    if (
      (Array.isArray(rawFilter) || isSetLike(rawFilter)) &&
      isDirtySequence(rawFilter)
    ) {
      return false;
    }
    if (
      filterKey === "conditions" &&
      hasDirtyConditionPayload(rawFilter, new WeakSet([extracted]), isCodeMode)
    ) {
      return false;
    }
    const sanitized = sanitizeFilterField(rawFilter);
    if (sanitized === INVALID_JSON_CORE_INPUT) {
      return false;
    }
    extracted[filterKey] = sanitized;
  }

  const hasAnyColumnField =
    Object.hasOwn(extracted, "column") ||
    JSON_MERGE_COLUMN_ALIASES.some((alias) => Object.hasOwn(extracted, alias));
  if (
    isCodeMode &&
    !hasAnyColumnField &&
    isRecord(extracted["conditions"])
  ) {
    const unpacked = resolveConditionsPolymorphism(extracted);
    if (isRecord(unpacked)) {
      for (const key of Object.keys(extracted)) {
        if (!Object.hasOwn(unpacked, key)) {
          Reflect.deleteProperty(extracted, key);
        }
      }
      Object.assign(extracted, unpacked);
    }
  }
  return true;
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_array_append`.
 * Preserves `value: null`, unpacks option-object `conditions` in Code Mode when
 * `column` is omitted, normalizes documented aliases and JSON-encoded
 * single-element path strings, and rejects dirty containers or own `__proto__`.
 */
export const preprocessJsonArrayAppendInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const extracted = extractCleanTopLevelRecord(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isCodeMode) {
    if (hasDisallowedDirectJsonContainerInputs(extracted)) {
      return INVALID_JSON_CORE_INPUT;
    }
    for (const rawWhereKey of ["whereClause", "where_clause"] as const) {
      const rawWhere = extracted[rawWhereKey];
      if (
        rawWhere !== undefined &&
        rawWhere !== null &&
        typeof rawWhere !== "string"
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
  }

  if (!normalizeArrayAppendFilters(extracted, isCodeMode)) {
    return INVALID_JSON_CORE_INPUT;
  }

  movePayloadAliasesPreservingNull(
    extracted,
    "value",
    JSON_ARRAY_APPEND_VALUE_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "path", JSON_ARRAY_APPEND_PATH_ALIASES);

  if (
    !normalizeSharedSetRemoveFields(extracted, isCodeMode) ||
    !normalizeCleanPathContainer(extracted)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (isCodeMode && typeof extracted["path"] === "string") {
    const trimmed = extracted["path"].trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          extracted["path"] = trimDollarString(parsed[0]);
        }
      } catch {
        // Leave non-JSON bracketed strings for path validation
      }
    }
  }

  if (Object.hasOwn(extracted, "value") && extracted["value"] === undefined) {
    Reflect.deleteProperty(extracted, "value");
  }

  return extracted;
};
