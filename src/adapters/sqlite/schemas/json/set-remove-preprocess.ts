/**
 * Dual-Schema preprocessing and container sanitization for `sqlite_json_set`
 * and `sqlite_json_remove`.
 *
 * All helpers are idempotent so handler normalization and `*ValidationSchema`
 * parsing produce identical canonical shapes while preserving `_rawConditionMap`
 * and rejecting dirty containers, own `__proto__`, and Symbol keys.
 */

import { applyConditionPolymorphism } from "../../../../utils/conditions-polymorphism.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceOptionalExpectedVersion,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import {
  hasSparseArrayDeep,
  stripLeadingWhereSql,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceJsonPathsRegistration,
  coerceJsonPathsValidation,
} from "./select-query-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  extractCleanTopLevelRecord,
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
  sanitizeFilterField,
  unwrapSingleStringContainer,
} from "./validate-merge-preprocess.js";

/** JSON path aliases mapped into canonical `path` for `sqlite_json_set` and `sqlite_json_remove`. */
export const JSON_SET_PATH_ALIASES = [
  "jsonPath", "json_path", "targetPath", "target_path",
  "objectPath", "object_path", "arrayPath", "array_path",
] as const;

/** Value aliases mapped into canonical `value` for `sqlite_json_set` (preserving JSON `null`). */
export const JSON_SET_VALUE_ALIASES = ["newValue", "new_value", "data"] as const;

/** Multi-update array/map aliases mapped into canonical `sets` for `sqlite_json_set`. */
export const JSON_SET_SETS_ALIASES = ["set", "updates", "entries"] as const;

/** Multi-path aliases mapped into canonical `paths` for `sqlite_json_remove`. */
export const JSON_REMOVE_PATHS_ALIASES = ["jsonPaths", "json_paths", "keys"] as const;

const SET_ENTRY_ALLOWED_KEYS = new Set([
  "path",
  ...JSON_SET_PATH_ALIASES,
  "value",
  ...JSON_SET_VALUE_ALIASES,
]);

export const trimDollarString = (val: unknown): unknown =>
  typeof val === "string" && val.trim().startsWith("$") ? val.trim() : val;

export const isDirtySequence = (val: unknown): boolean => {
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return (
      hasExtraContainerProperties(items, true) ||
      Object.getOwnPropertySymbols(items).length > 0 ||
      hasSparseArrayDeep(items)
    );
  }
  if (isSetLike(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    );
  }
  return false;
};

export const movePayloadAliasesPreservingNull = (
  target: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  for (const alias of aliases) {
    if (!Object.hasOwn(target, alias)) {
      continue;
    }
    const aliasVal = target[alias];
    Reflect.deleteProperty(target, alias);
    if (target[canonical] === undefined && aliasVal !== undefined) {
      target[canonical] = aliasVal;
    }
  }
};

/**
 * Normalize a single `sets` entry `{ path, value }` (including aliases) while
 * rejecting dirty objects/Symbols/own `__proto__` and preserving extra keys so
 * `.strict()` item validation catches unknown properties instead of dropping them.
 */
export const normalizeSetEntry = (item: unknown): unknown => {
  if (isDisallowedValueObject(item)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isPlainZeroArgObject(item) || !isRecord(item)) {
    return item;
  }
  if (hasForbiddenCoreOwnKeys(item)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = copySafePlainRecord(item);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveAliasesIntoCanonical(safe, "path", JSON_SET_PATH_ALIASES);
  movePayloadAliasesPreservingNull(safe, "value", JSON_SET_VALUE_ALIASES);

  if (Object.hasOwn(safe, "path")) {
    safe["path"] = trimDollarString(safe["path"]);
  }
  if (Object.hasOwn(safe, "value") && safe["value"] === undefined) {
    Reflect.deleteProperty(safe, "value");
  }
  return safe;
};

const coerceSetsInternal = (val: unknown, depth: number): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (isDirtySequence(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (isSetLike(val)) {
    return coerceSetsInternal(Array.from(val), depth);
  }

  if (isMapLike(val)) {
    const safeMap = extractSafeMapRecord(val);
    if (typeof safeMap === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    return coerceSetsInternal(safeMap, depth);
  }

  if (typeof val === "string") {
    if (depth >= 1) {
      return val;
    }
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceSetsInternal(parsed, depth + 1);
      } catch {
        return val;
      }
    }
    return val;
  }

  if (Array.isArray(val)) {
    const normalized: unknown[] = [];
    for (const item of val) {
      const entry = normalizeSetEntry(item);
      if (entry === INVALID_JSON_CORE_INPUT) {
        return INVALID_JSON_CORE_INPUT;
      }
      normalized.push(entry);
    }
    return normalized;
  }

  if (isPlainZeroArgObject(val) && isRecord(val)) {
    if (hasForbiddenCoreOwnKeys(val)) {
      return INVALID_JSON_CORE_INPUT;
    }
    const safeObj = copySafePlainRecord(val);
    if (typeof safeObj === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    const keys = Object.keys(safeObj);
    const hasPathKey =
      typeof safeObj["path"] === "string" ||
      JSON_SET_PATH_ALIASES.some((k) => typeof safeObj[k] === "string");
    const hasValueKey =
      "value" in safeObj ||
      JSON_SET_VALUE_ALIASES.some((k) => k in safeObj);
    if (
      hasPathKey &&
      hasValueKey &&
      keys.every((k) => SET_ENTRY_ALLOWED_KEYS.has(k))
    ) {
      const entry = normalizeSetEntry(safeObj);
      return entry === INVALID_JSON_CORE_INPUT ? INVALID_JSON_CORE_INPUT : [entry];
    }

    const entries = Object.entries(safeObj);
    if (
      entries.length > 0 &&
      entries.every(([k]) => k.trim().startsWith("$"))
    ) {
      return entries.map(([path, value]) => ({
        path: path.trim(),
        value,
      }));
    }
    return safeObj;
  }

  return INVALID_JSON_CORE_INPUT;
};

/**
 * Coerce `sqlite_json_set.sets` (arrays, Sets, Maps, `$-keyed` objects, or JSON
 * strings), rejecting dirty containers and own `__proto__`.
 */
export const coerceSetsValidation = (val: unknown): unknown =>
  coerceSetsInternal(val, 0);

/**
 * Container-safe registration/validation coercer for `sqlite_json_remove.paths`.
 * Wraps `coerceJsonPathsRegistration` with dirty-container checks.
 */
export const coerceRemovePathsRegistration = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (isDisallowedValueObject(val) || isDirtySequence(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const coerced = coerceJsonPathsRegistration(val);
  return typeof coerced === "symbol" ? INVALID_JSON_CORE_INPUT : coerced;
};

/**
 * Container-safe validation coercer for `sqlite_json_remove.paths`.
 * Accepts arrays, Sets, JSON-array strings, and comma-separated `$`-path strings.
 */
export const coerceRemovePathsValidation = (val: unknown): unknown => {
  const checked = coerceRemovePathsRegistration(val);
  if (checked === undefined || typeof checked === "symbol") {
    return checked;
  }
  const coerced = coerceJsonPathsValidation(checked);
  return typeof coerced === "symbol" ? INVALID_JSON_CORE_INPUT : coerced;
};

export const normalizeSharedSetRemoveFields = (
  extracted: Record<string, unknown>,
  isCodeMode = false,
): boolean => {
  moveAliasesIntoCanonical(extracted, "table", JSON_MERGE_TABLE_ALIASES);
  moveAliasesIntoCanonical(extracted, "schema", JSON_MERGE_SCHEMA_ALIASES);
  moveAliasesIntoCanonical(extracted, "column", JSON_MERGE_COLUMN_ALIASES);
  moveAliasesIntoCanonical(extracted, "conditions", JSON_MERGE_CONDITIONS_ALIASES);
  moveAliasesIntoCanonical(extracted, "whereClause", JSON_MERGE_WHERE_ALIASES);
  moveAliasesIntoCanonical(extracted, "expectedVersion", JSON_MERGE_VERSION_ALIASES);

  for (const scalarKey of ["table", "schema", "column"] as const) {
    if (Object.hasOwn(extracted, scalarKey)) {
      const unwrapped = unwrapSingleStringContainer(extracted[scalarKey]);
      if (unwrapped === INVALID_JSON_CORE_INPUT) {
        return false;
      }
      extracted[scalarKey] = unwrapped;
    }
  }

  if (extracted["schema"] === null || extracted["schema"] === undefined) {
    Reflect.deleteProperty(extracted, "schema");
  } else if (
    typeof extracted["table"] === "string" &&
    extracted["table"].trim() !== "" &&
    typeof extracted["schema"] === "string" &&
    extracted["schema"].trim() !== ""
  ) {
    applySchemaToTable(extracted, isCodeMode);
    Reflect.deleteProperty(extracted, "schema");
  }

  if (extracted["conditions"] === null) {
    Reflect.deleteProperty(extracted, "conditions");
  }
  if (extracted["whereClause"] === null) {
    Reflect.deleteProperty(extracted, "whereClause");
  }
  for (const filterKey of ["conditions", "whereClause"] as const) {
    if (Object.hasOwn(extracted, filterKey)) {
      const sanitized = sanitizeFilterField(extracted[filterKey]);
      if (sanitized === INVALID_JSON_CORE_INPUT) {
        return false;
      }
      extracted[filterKey] = sanitized;
    }
  }
  applyConditionPolymorphism(extracted);
  if (typeof extracted["whereClause"] === "string") {
    extracted["whereClause"] = stripLeadingWhereSql(extracted["whereClause"]);
  }

  if (Object.hasOwn(extracted, "expectedVersion")) {
    const rawVersion = extracted["expectedVersion"];
    if (rawVersion === null || rawVersion === undefined) {
      Reflect.deleteProperty(extracted, "expectedVersion");
    } else {
      const coercedVersion = coerceOptionalExpectedVersion(rawVersion);
      if (coercedVersion === INVALID_CORE_UPSERT_BATCH_INPUT) {
        return false;
      }
      extracted["expectedVersion"] = coercedVersion;
    }
  }
  return true;
};

export const normalizeCleanPathContainer = (
  extracted: Record<string, unknown>,
): boolean => {
  if (!Object.hasOwn(extracted, "path")) {
    return true;
  }
  const rawPath = extracted["path"];
  if (rawPath === null || rawPath === undefined) {
    Reflect.deleteProperty(extracted, "path");
    return true;
  }
  if (isDisallowedValueObject(rawPath)) {
    return false;
  }
  if (Array.isArray(rawPath) || isSetLike(rawPath)) {
    if (isDirtySequence(rawPath)) {
      return false;
    }
    const items = Array.isArray(rawPath) ? rawPath : Array.from(rawPath);
    if (items.length === 1 && typeof items[0] === "string") {
      extracted["path"] = trimDollarString(items[0]);
      return true;
    }
    extracted["path"] = items;
    return true;
  }
  if (isMapLike(rawPath)) {
    const mapped = extractSafeMapRecord(rawPath);
    if (typeof mapped === "symbol") {
      return false;
    }
    extracted["path"] = mapped;
    return true;
  }
  if (isPlainZeroArgObject(rawPath) && isRecord(rawPath)) {
    const safePath = copySafePlainRecord(rawPath);
    if (typeof safePath === "symbol") {
      return false;
    }
    extracted["path"] = safePath;
    return true;
  }
  if (typeof rawPath === "string") {
    extracted["path"] = trimDollarString(rawPath);
    return true;
  }
  return true;
};

const prepareSetRemoveBase = (
  extracted: Record<string, unknown>,
  isCodeMode = false,
): boolean => {
  moveAliasesIntoCanonical(extracted, "path", JSON_SET_PATH_ALIASES);
  return (
    normalizeSharedSetRemoveFields(extracted, isCodeMode) &&
    normalizeCleanPathContainer(extracted)
  );
};

const applyOptionalFieldCoercion = (
  extracted: Record<string, unknown>,
  field: string,
  coerce: (val: unknown) => unknown,
): boolean => {
  if (!Object.hasOwn(extracted, field)) {
    return true;
  }
  const coerced = coerce(extracted[field]);
  if (coerced === INVALID_JSON_CORE_INPUT) {
    return false;
  }
  if (coerced === undefined) {
    Reflect.deleteProperty(extracted, field);
  } else {
    extracted[field] = coerced;
  }
  return true;
};

const extractCleanSetRemoveTopLevel = (
  rawVal: unknown,
): Record<string, unknown> | symbol => {
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  return extractCleanTopLevelRecord(rawVal);
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_set`.
 * Preserves `value: null`, normalizes documented aliases, converts `sets`
 * aliases/objects/Maps/Sets, and rejects dirty containers or own `__proto__`.
 */
export const preprocessJsonSetInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const extracted = extractCleanSetRemoveTopLevel(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  movePayloadAliasesPreservingNull(extracted, "value", JSON_SET_VALUE_ALIASES);
  moveAliasesIntoCanonical(extracted, "sets", JSON_SET_SETS_ALIASES);
  if (!prepareSetRemoveBase(extracted, isCodeMode)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (Object.hasOwn(extracted, "value") && extracted["value"] === undefined) {
    Reflect.deleteProperty(extracted, "value");
  }

  if (!applyOptionalFieldCoercion(extracted, "sets", coerceSetsValidation)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return extracted;
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_remove`.
 * Normalizes documented aliases, handles clean multi-element `path` arrays/Sets
 * by moving them into `paths`, and rejects dirty containers or own `__proto__`.
 */
export const preprocessJsonRemoveInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const extracted = extractCleanSetRemoveTopLevel(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveAliasesIntoCanonical(extracted, "paths", JSON_REMOVE_PATHS_ALIASES);
  if (!prepareSetRemoveBase(extracted, isCodeMode)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Array.isArray(extracted["path"]) &&
    extracted["path"].length > 0 &&
    extracted["path"].every((item) => typeof item === "string") &&
    extracted["paths"] === undefined
  ) {
    extracted["paths"] = extracted["path"].map((item) => trimDollarString(item));
    Reflect.deleteProperty(extracted, "path");
  }

  if (!applyOptionalFieldCoercion(extracted, "paths", coerceRemovePathsValidation)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return extracted;
};
