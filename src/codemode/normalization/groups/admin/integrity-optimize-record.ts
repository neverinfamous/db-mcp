/**
 * Key-Order-Independent Record Normalization, Dirty Container Guards &
 * Conflict-Checked Merging for Code Mode `admin.integrityCheck` and `admin.optimize`.
 */

import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  coerceMaxErrorsCmp,
  coerceOptimizeBoolCmp,
  defineProp,
  identifiersEqual,
  INTEGRITY_MAX_KEYS,
  INTEGRITY_TABLE_KEYS,
  isBlankLiteral,
  isDirtyMap,
  isMapObj,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  OPTIMIZE_TABLE_KEYS,
  SCHEMA_KEYS,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";

export const INTEGRITY_KNOWN_KEYS_SET: ReadonlySet<string> = new Set([
  ...INTEGRITY_TABLE_KEYS,
  ...SCHEMA_KEYS,
  ...INTEGRITY_MAX_KEYS,
]);

export const OPTIMIZE_KNOWN_KEYS_SET: ReadonlySet<string> = new Set([
  ...OPTIMIZE_TABLE_KEYS,
  ...SCHEMA_KEYS,
  "reindex",
  "analyze",
]);

export const isUnquotedBlankScalar = (val: unknown): boolean => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      isSparseArray(val) ||
      val.length !== 1
    ) {
      return false;
    }
    const inner: unknown = val[0];
    return typeof inner === "string" && inner.trim() === "";
  }
  if (isSetObj(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return false;
    }
    const items = Array.from(val);
    if (items.length !== 1) {
      return false;
    }
    const inner: unknown = items[0];
    return typeof inner === "string" && inner.trim() === "";
  }
  return typeof val === "string" && val.trim() === "";
};

const isSnakeKeySkippable = (
  camelKey: string,
  value: unknown,
  allKnownKeysSet: ReadonlySet<string>,
): boolean => {
  if (value === undefined || value === null) {
    return true;
  }
  if (allKnownKeysSet.has(camelKey)) {
    return isUnquotedBlankScalar(value);
  }
  return false;
};

/**
 * Normalize `snake_case` keys in a clean plain `integrityCheck`/`optimize` record
 * in key-order-independent fashion while retaining conflicting `snake_case` vs
 * `camelCase` entries and preserving `'""'` / `"''"` / `"[]"` / `[]` / `{}`.
 */
export function normalizeIntegrityOptimizeObjectRecord(
  arg: Record<string, unknown>,
  allKnownKeysSet: ReadonlySet<string>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];

  for (const [key, value] of Object.entries(arg)) {
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(key)) {
      continue;
    }
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey) {
      defineProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const hasExisting = Object.hasOwn(normalized, camelKey);
    const existing = hasExisting ? normalized[camelKey] : undefined;
    const nextSkip = isSnakeKeySkippable(camelKey, value, allKnownKeysSet);
    const existingSkip = isSnakeKeySkippable(
      camelKey,
      existing,
      allKnownKeysSet,
    );
    if (!hasExisting || existing === undefined) {
      defineProp(normalized, camelKey, value);
    } else if (existingSkip && !nextSkip) {
      defineProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

/** True when a value is a dirty/sparse/cyclic container, disallowed primitive, or non-plain object. */
export function isDirtyAdminArgStrict(val: unknown): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      isSparseArray(val) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, true)
    );
  }
  if (isSetObj(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, true)
    );
  }
  if (isMapObj(val)) {
    return isDirtyMap(val) || hasDirtyAdminValue(val, new WeakSet(), true, true);
  }
  return (
    !isPlainZeroArgObject(val) ||
    hasForbiddenAdminOwnKeys(val) ||
    hasDirtyAdminValue(val, new WeakSet(), true, true)
  );
}

/** Unwrap a single-element non-nullish scalar/Map slot without unwrapping `[undefined]`/`[null]`/`[["x"]]`. */
export function unwrapCleanSlotStrict(arg: unknown): unknown {
  if (arg === null || arg === undefined || typeof arg !== "object") {
    return arg;
  }
  if (Array.isArray(arg)) {
    if (arg.length !== 1) return arg;
    const inner: unknown = arg[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner)
      ? isDirtyMap(inner)
        ? arg
        : mapToSafePlainObject(inner)
      : inner;
  }
  if (isSetObj(arg)) {
    const items = Array.from(arg);
    if (items.length !== 1) return arg;
    const inner: unknown = items[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner)
      ? isDirtyMap(inner)
        ? arg
        : mapToSafePlainObject(inner)
      : inner;
  }
  if (isMapObj(arg)) {
    return mapToSafePlainObject(arg);
  }
  return arg;
}

const pruneBlankStringGroups = (
  rec: Record<string, unknown>,
  groups: readonly ReadonlySet<string>[],
): void => {
  for (const group of groups) {
    let hasNonBlank = false;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v !== undefined && v !== null && !isUnquotedBlankScalar(v)) {
        if (typeof v === "string" || Array.isArray(v) || isSetObj(v)) {
          hasNonBlank = true;
          break;
        }
      }
    }
    if (!hasNonBlank) continue;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v === null || v === undefined || isUnquotedBlankScalar(v)) {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
};

const pruneBlankMaxErrorsInRecord = (rec: Record<string, unknown>): void => {
  let hasValidMax = false;
  for (const k of INTEGRITY_MAX_KEYS) {
    if (!Object.hasOwn(rec, k)) continue;
    const v = rec[k];
    if (v !== undefined && v !== null && !isUnquotedBlankScalar(v)) {
      if (typeof coerceMaxErrorsCmp(v) === "number") {
        hasValidMax = true;
        break;
      }
    }
  }
  if (!hasValidMax) return;
  for (const k of INTEGRITY_MAX_KEYS) {
    if (Object.hasOwn(rec, k) && isBlankLiteral(rec[k])) {
      Reflect.deleteProperty(rec, k);
    }
  }
};

const optionValuesMatch = (key: string, a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (SCHEMA_KEYS.has(key)) return identifiersEqual(a, b);
  if (INTEGRITY_TABLE_KEYS.has(key) || OPTIMIZE_TABLE_KEYS.has(key)) {
    return valuesTrimEqual(a, b);
  }
  if (INTEGRITY_MAX_KEYS.has(key)) {
    const na = coerceMaxErrorsCmp(a);
    const nb = coerceMaxErrorsCmp(b);
    return typeof na === "number" && typeof nb === "number" && Object.is(na, nb);
  }
  if (key === "reindex" || key === "analyze") {
    const ba = coerceOptimizeBoolCmp(a);
    const bb = coerceOptimizeBoolCmp(b);
    return typeof ba === "boolean" && typeof bb === "boolean" && ba === bb;
  }
  return false;
};

/** Merge option records while normalizing `snake_case` and rejecting conflicting/blank overrides. */
export function mergeIntegrityOptimizeOptionRecords(
  records: readonly Record<string, unknown>[],
  allKnownKeysSet: ReadonlySet<string>,
  stringGroups: readonly ReadonlySet<string>[],
  isCheck: boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeIntegrityOptimizeObjectRecord(
      rec,
      allKnownKeysSet,
    );
    pruneBlankStringGroups(normalized, stringGroups);
    if (isCheck) {
      pruneBlankMaxErrorsInRecord(normalized);
    }
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!optionValuesMatch(k, existing, v)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }
  return merged;
}

/** Reject positional vs options overrides, including explicit blank string options. */
export function assertPositionalVsOptionsStrict(
  canonKey: string,
  posVal: unknown,
  opts: Record<string, unknown>,
  groupKeys: ReadonlySet<string>,
  compare: (a: unknown, b: unknown) => boolean,
): void {
  if (posVal === undefined || posVal === null || isBlankLiteral(posVal)) {
    return;
  }
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (!groupKeys.has(optKey) || optVal === undefined || optVal === null) {
      continue;
    }
    if (isBlankLiteral(optVal) || !compare(posVal, optVal)) {
      throw new ValidationError(
        `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
      );
    }
  }
}
