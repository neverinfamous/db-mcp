/**
 * `sets` & `paths` Coercion Helpers for `json/set-remove-preprocess.ts`
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { hasSparseArrayDeep } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceJsonPathsRegistration,
  coerceJsonPathsValidation,
} from "./select-query-preprocess.js";
import {
  isMapLike,
  isSetLike,
  moveAliasesIntoCanonical,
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

const coerceSetsObjectEntry = (val: Record<string, unknown>): unknown => {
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
  if (entries.length > 0 && entries.every(([k]) => k.trim().startsWith("$"))) {
    return entries.map(([path, value]) => ({
      path: path.trim(),
      value,
    }));
  }
  return safeObj;
};

const coerceSetsInternal = (val: unknown, depth: number): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (isDisallowedValueObject(val) || isDirtySequence(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (isSetLike(val)) {
    return coerceSetsInternal(Array.from(val), depth);
  }
  if (isMapLike(val)) {
    const safeMap = extractSafeMapRecord(val);
    return typeof safeMap === "symbol"
      ? INVALID_JSON_CORE_INPUT
      : coerceSetsInternal(safeMap, depth);
  }
  if (typeof val === "string") {
    if (depth >= 1) return val;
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
      if (entry === INVALID_JSON_CORE_INPUT) return INVALID_JSON_CORE_INPUT;
      normalized.push(entry);
    }
    return normalized;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return coerceSetsObjectEntry(val);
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
