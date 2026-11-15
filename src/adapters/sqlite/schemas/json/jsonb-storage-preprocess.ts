/**
 * JSONB Convert & Storage Info Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank normalization,
 * tuple/Map unwrapping, schema/table merging, and alias promotion so exported
 * MCP registration schemas (`JsonbConvertSchema`, `JsonStorageInfoSchema`)
 * remain pure `.strict()` `ZodObject` definitions while handler validation
 * enforces full semantic and OCC contracts.
 */

import {
  applyConditionPolymorphism,
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../codemode/normalization/primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapJsonTupleOrMapParams } from "../../tools/json-operations/helpers-validator-columns.js";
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
  JSON_MERGE_COLUMN_ALIASES as JSONB_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES as JSONB_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES as JSONB_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES as JSONB_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES as JSONB_CONVERT_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES as JSONB_WHERE_ALIASES,
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
  sanitizeFilterField,
} from "./validate-merge-preprocess.js";

export {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
};

/** Documented aliases for `sampleSize` on `sqlite_json_storage_info`. */
export const JSON_STORAGE_SAMPLE_SIZE_ALIASES = [
  "sample",
  "sample_size",
  "limit",
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
  "topK",
  "top_k",
] as const;

/** Complete alias group list for `sqlite_jsonb_convert`. */
export const JSONB_CONVERT_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
  { canonical: "expectedVersion", aliases: JSONB_CONVERT_VERSION_ALIASES },
];

/** Complete alias group list for `sqlite_json_storage_info`. */
export const JSON_STORAGE_INFO_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "sampleSize", aliases: JSON_STORAGE_SAMPLE_SIZE_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
];

const CONDITION_INPUT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "where_clause",
]);

const isBinaryOrDateValue = (val: unknown): boolean =>
  val instanceof Date || ArrayBuffer.isView(val);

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
  methodName: "jsonbConvert" | "storageInfo" | "normalizeColumn" | "securityScan",
  aliasGroups: readonly AliasGroup[],
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  let candidate: unknown = rawVal;
  if (Array.isArray(rawVal)) {
    if (
      rawVal.length === 0 ||
      hasExtraContainerProperties(rawVal, true) ||
      Object.getOwnPropertySymbols(rawVal).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    candidate = unwrapJsonTupleOrMapParams(rawVal, methodName);
  }

  const incomingRawMap = isRecord(candidate)
    ? captureIncomingRawConditionMap(candidate)
    : undefined;

  const safe = extractSafeTopLevelRecord(candidate, ["table", "tableName"]);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const [k, v] of Object.entries(safe)) {
    const allowBinaryOrDate = CONDITION_INPUT_KEYS.has(k);
    if (v !== undefined && hasDeepDirtyOrProto(v, allowBinaryOrDate)) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  for (const group of aliasGroups) {
    moveAliasesIntoCanonical(safe, group.canonical, group.aliases);
  }

  attachRawConditionMap(safe["conditions"], incomingRawMap);
  unpackSchemaTableTuple(safe);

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
    applySchemaToTable(safe);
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
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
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
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  prepareJsonbOrStorageRecord(
    rawVal,
    "jsonbConvert",
    JSONB_CONVERT_ALIAS_GROUPS,
  );

/**
 * [BOUNDARY] Pre-shift sanitizer for `sqlite_json_storage_info` handlers.
 * Enforces non-plain/dirty-container/`__proto__` guards and alias promotion
 * without breaking attached-schema or dotted-table positional shifts.
 */
export const prepareJsonStorageInfoForShift = (
  rawVal: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  prepareJsonbOrStorageRecord(
    rawVal,
    "storageInfo",
    JSON_STORAGE_INFO_ALIAS_GROUPS,
  );

/**
 * [BOUNDARY] Full idempotent preprocessor for `sqlite_jsonb_convert`.
 */
export const preprocessJsonbConvertInput = (rawVal: unknown): unknown => {
  const safe = prepareJsonbConvertForShift(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe);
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

/**
 * [BOUNDARY] Full idempotent preprocessor for `sqlite_json_storage_info`.
 */
export const preprocessJsonStorageInfoInput = (rawVal: unknown): unknown => {
  const safe = prepareJsonStorageInfoForShift(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe);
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
