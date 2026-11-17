/**
 * JSONB Convert & Storage Info Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank normalization,
 * tuple/Map unwrapping, schema/table merging, and alias promotion so exported
 * MCP registration schemas (`JsonbConvertSchema`, `JsonStorageInfoSchema`)
 * remain pure `.strict()` `ZodObject` definitions while handler validation
 * enforces full semantic and OCC contracts.
 */

import { applyConditionPolymorphism } from "../../../../utils/conditions-polymorphism.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceOptionalExpectedVersion,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { type AliasGroup } from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceJsonConditionsValue,
  coerceNullableWhereString,
} from "./select-query-preprocess.js";
import {
  coerceNullableStringPreservingBlank,
  extractSafeTopLevelRecord,
  isPlainRecord,
  normalizeCleanMapCondition,
} from "./validate-extract-preprocess.js";
import {
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
  sanitizeFilterField,
} from "./validate-merge-preprocess.js";
import {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_ALIAS_GROUPS,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  JSON_STORAGE_INFO_ALIAS_GROUPS,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
} from "./jsonb-storage-aliases.js";

export {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_ALIAS_GROUPS,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  JSON_STORAGE_INFO_ALIAS_GROUPS,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
};

const CONDITION_INPUT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "where_clause",
]);

const hasDisallowedDirectConditionContainer = (val: unknown): boolean =>
  isMapLike(val) ||
  isSetLike(val) ||
  (Array.isArray(val) && val.some(isMapLike));

const isBinaryOrDateValue = (val: unknown): boolean =>
  val instanceof Date || ArrayBuffer.isView(val) || val instanceof ArrayBuffer;

export const hasDeepDirtyOrProto = (
  val: unknown,
  allowBinaryOrDate: boolean,
  seen = new Set<unknown>(),
): boolean => {
  if (typeof val !== "object" || val === null) {
    return typeof val === "symbol";
  }
  if (seen.has(val)) {
    return false;
  }
  seen.add(val);
  if (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.hasOwn(val, "__proto__")
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    return val.some((item) =>
      hasDeepDirtyOrProto(item, allowBinaryOrDate, seen),
    );
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const item of val) {
      if (hasDeepDirtyOrProto(item, allowBinaryOrDate, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      const k: unknown = entry[0];
      const v: unknown = entry[1];
      if (
        typeof k === "symbol" ||
        typeof k === "function" ||
        (typeof k === "object" && k !== null) ||
        k === "__proto__"
      ) {
        return true;
      }
      if (hasDeepDirtyOrProto(v, allowBinaryOrDate, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return Object.values(val).some((child) =>
      hasDeepDirtyOrProto(child, allowBinaryOrDate, seen),
    );
  }
  if (allowBinaryOrDate && isBinaryOrDateValue(val)) {
    return false;
  }
  return true;
};

/** Strictly coerce `expectedVersion` without mapping blank strings to `undefined`. */
export const coerceJsonbExpectedVersion = (val: unknown): unknown => {
  const coerced = coerceOptionalExpectedVersion(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Registration-side coercer for `conditions` and its aliases (`condition`, `filter`). */
export const coerceJsonbConditionsReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyOrProto(val, true)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (isMapLike(val)) {
    const safeMap = extractSafeMapRecord(val);
    if (typeof safeMap === "symbol" || safeMap === undefined) {
      return INVALID_JSON_CORE_INPUT;
    }
    return coerceJsonConditionsValue(safeMap);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) {
      return val;
    }
    return coerceJsonConditionsValue(val.map(normalizeCleanMapCondition));
  }
  return coerceJsonConditionsValue(val);
};

/** Registration-side coercer for `whereClause` and its aliases (`where`, `where_clause`). */
export const coerceJsonbWhereReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyOrProto(val, true)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof val === "string") {
    return coerceNullableWhereString(val);
  }
  return coerceJsonbConditionsReg(val);
};

const captureIncomingRawConditionMap = (
  obj: Record<string, unknown>,
): unknown => {
  for (const key of ["conditions", "condition", "filter"] as const) {
    const val = obj[key];
    if (Array.isArray(val)) {
      const marker: unknown = Reflect.get(val, "_rawConditionMap");
      if (marker !== undefined) {
        return marker;
      }
    }
  }
  return undefined;
};

const attachRawConditionMap = (target: unknown, marker: unknown): void => {
  if (
    marker !== undefined &&
    Array.isArray(target) &&
    !Object.hasOwn(target, "_rawConditionMap")
  ) {
    Object.defineProperty(target, "_rawConditionMap", {
      value: marker,
      enumerable: false,
      configurable: true,
    });
  }
};

const unpackSchemaTableTuple = (target: Record<string, unknown>): void => {
  if (!Object.hasOwn(target, "table")) {
    return;
  }
  const rawTable = target["table"];
  const tuple: unknown = isSetLike(rawTable) ? Array.from(rawTable) : rawTable;
  if (
    (target["schema"] === undefined || target["schema"] === null) &&
    Array.isArray(tuple) &&
    tuple.length === 2 &&
    typeof tuple[0] === "string" &&
    typeof tuple[1] === "string"
  ) {
    target["schema"] = tuple[0];
    target["table"] = tuple[1];
  }
};

export const prepareJsonbOrStorageRecord = (
  rawVal: unknown,
  _methodName: "jsonbConvert" | "storageInfo" | "normalizeColumn" | "securityScan",
  aliasGroups: readonly AliasGroup[],
  isCodeMode = true,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  const incomingRawMap = isRecord(rawVal)
    ? captureIncomingRawConditionMap(rawVal)
    : undefined;

  const safe = extractSafeTopLevelRecord(
    rawVal,
    isCodeMode ? ["table", "tableName"] : [],
    isCodeMode,
  );
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const [k, v] of Object.entries(safe)) {
    const allowBinaryOrDate = CONDITION_INPUT_KEYS.has(k);
    if (v !== undefined && hasDeepDirtyOrProto(v, allowBinaryOrDate)) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!isCodeMode) {
    for (const condKey of CONDITION_INPUT_KEYS) {
      if (Object.hasOwn(safe, condKey) && hasDisallowedDirectConditionContainer(safe[condKey])) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
  }

  for (const group of aliasGroups) {
    moveAliasesIntoCanonical(safe, group.canonical, group.aliases);
  }

  attachRawConditionMap(safe["conditions"], incomingRawMap);
  if (isCodeMode) {
    unpackSchemaTableTuple(safe);
  }

  for (const idField of ["table", "schema", "column"] as const) {
    if (!Object.hasOwn(safe, idField)) {
      continue;
    }
    const unwrapped = coerceNullableStringPreservingBlank(safe[idField]);
    if (unwrapped === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (unwrapped === undefined) {
      Reflect.deleteProperty(safe, idField);
    } else {
      safe[idField] = unwrapped;
    }
  }

  if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  } else if (
    typeof safe["schema"] === "string" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, isCodeMode);
    Reflect.deleteProperty(safe, "schema");
  }

  for (const optKey of [
    "conditions",
    "whereClause",
    "sampleSize",
    "expectedVersion",
  ] as const) {
    if (
      Object.hasOwn(safe, optKey) &&
      (safe[optKey] === null || safe[optKey] === undefined)
    ) {
      Reflect.deleteProperty(safe, optKey);
    }
  }

  return safe;
};

const normalizeFilterSlot = (rawVal: unknown, marker: unknown): unknown => {
  const sanitized = sanitizeFilterField(rawVal);
  if (sanitized === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (Array.isArray(sanitized)) {
    const mapped = sanitized.map(normalizeCleanMapCondition);
    attachRawConditionMap(mapped, marker);
    return mapped;
  }
  return normalizeCleanMapCondition(sanitized);
};

export const finalizePostShiftFilterAndContainers = (
  safe: Record<string, unknown>,
  isCodeMode = true,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (!isCodeMode) {
    for (const k of ["conditions", "whereClause"] as const) {
      if (hasDisallowedDirectConditionContainer(safe[k])) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
  }
  const incomingRawMap: unknown = Array.isArray(safe["conditions"])
    ? Reflect.get(safe["conditions"], "_rawConditionMap")
    : undefined;

  if (Object.hasOwn(safe, "whereClause")) {
    const rawWhere = safe["whereClause"];
    const nextWhere =
      typeof rawWhere === "string"
        ? coerceNullableStringPreservingBlank(rawWhere)
        : normalizeFilterSlot(rawWhere, undefined);
    if (nextWhere === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["whereClause"] = nextWhere;
  }

  if (Object.hasOwn(safe, "conditions")) {
    const nextCond = normalizeFilterSlot(safe["conditions"], incomingRawMap);
    if (nextCond === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["conditions"] = nextCond;
  }

  if (
    typeof safe["conditions"] === "string" ||
    isPlainRecord(safe["conditions"]) ||
    safe["whereClause"] !== undefined
  ) {
    applyConditionPolymorphism(safe);
    attachRawConditionMap(safe["conditions"], incomingRawMap);
  }

  if (Object.hasOwn(safe, "conditions") && safe["conditions"] !== undefined) {
    const condPost = sanitizeFilterField(safe["conditions"]);
    if (condPost === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    attachRawConditionMap(condPost, incomingRawMap);
    safe["conditions"] = condPost;
  }

  return safe;
};

/**
 * [BOUNDARY] Pre-shift sanitizer for `sqlite_jsonb_convert` handlers.
 * Enforces non-plain/dirty-container/`__proto__` guards and alias promotion
 * without breaking attached-schema or dotted-table positional shifts.
 */
export const prepareJsonbConvertForShift = (
  rawVal: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  prepareJsonbOrStorageRecord(
    rawVal,
    "jsonbConvert",
    JSONB_CONVERT_ALIAS_GROUPS,
    isCodeMode,
  );

/**
 * [BOUNDARY] Pre-shift sanitizer for `sqlite_json_storage_info` handlers.
 * Enforces non-plain/dirty-container/`__proto__` guards and alias promotion
 * without breaking attached-schema or dotted-table positional shifts.
 */
export const prepareJsonStorageInfoForShift = (
  rawVal: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  prepareJsonbOrStorageRecord(
    rawVal,
    "storageInfo",
    JSON_STORAGE_INFO_ALIAS_GROUPS,
    isCodeMode,
  );

/** [BOUNDARY] Full idempotent preprocessor for `sqlite_jsonb_convert`. */
export const preprocessJsonbConvertInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = prepareJsonbConvertForShift(rawVal, isCodeMode);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe, isCodeMode);
  if (typeof finalized === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    Object.hasOwn(finalized, "expectedVersion") &&
    finalized["expectedVersion"] !== undefined
  ) {
    const coerced = coerceJsonbExpectedVersion(finalized["expectedVersion"]);
    if (coerced === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    finalized["expectedVersion"] = coerced;
  }
  return finalized;
};

/** [BOUNDARY] Full idempotent preprocessor for `sqlite_json_storage_info`. */
export const preprocessJsonStorageInfoInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = prepareJsonStorageInfoForShift(rawVal, isCodeMode);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe, isCodeMode);
  if (typeof finalized === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const rawSample = finalized["sampleSize"];
  if (
    rawSample !== undefined &&
    (typeof rawSample === "object" || typeof rawSample === "boolean")
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  return finalized;
};
