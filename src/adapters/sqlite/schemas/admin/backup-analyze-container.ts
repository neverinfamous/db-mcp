/**
 * Shared Container, Snake-Case, Blank-Fallback & Positional Helpers
 * for `sqlite_backup` and `sqlite_analyze`.
 *
 * Kept free of Zod and `backup-analyze-preprocess.ts` imports so both
 * Dual-Schema preprocessors and Code Mode single/multi-arg normalizers
 * share one authoritative contract without circular ESM dependencies.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_KEYS,
  BACKUP_ALL_KEYS,
} from "./backup-analyze-conflict-helpers.js";

export const BACKUP_ALL_KEYS_SET: ReadonlySet<string> = new Set(
  BACKUP_ALL_KEYS,
);
export const ANALYZE_TABLE_KEYS_SET: ReadonlySet<string> = new Set(
  ADMIN_TBL_KEYS,
);
export const ANALYZE_SCHEMA_KEYS_SET: ReadonlySet<string> = new Set(
  ADMIN_SCH_KEYS,
);
export const ANALYZE_ALL_KEYS_SET: ReadonlySet<string> = new Set([
  ...ADMIN_TBL_KEYS,
  ...ADMIN_SCH_KEYS,
]);

export const isSetContainer = (
  val: unknown,
): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

export const isMapContainer = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

export const hasSparseArrayHole = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

export const defineSafeBackupAnalyzeProp = (
  obj: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

export const stripBalancedPathQuotesAndTrim = (val: string): string => {
  const trimmed = val.trim();
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

export const cleanAnalyzeSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

export const unwrapSingleScalarOnly = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal)) {
    if (
      hasExtraContainerProperties(rawVal, true) ||
      hasSparseArrayHole(rawVal)
    ) {
      return rawVal;
    }
    return rawVal.length === 1 ? (rawVal as unknown[])[0] : rawVal;
  }
  if (isSetContainer(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return rawVal;
    }
    const items = Array.from(rawVal);
    return items.length === 1 ? items[0] : rawVal;
  }
  return rawVal;
};

/**
 * True only for unquoted blank strings (`""` / `"   "`), never `'""'`/`"''"`/`"[]"`/`[]`/`{}`.
 */
export const isUnquotedBlankBackupAnalyzeScalar = (val: unknown): boolean => {
  const u = unwrapSingleScalarOnly(val);
  return typeof u === "string" && u.trim() === "";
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
    return isUnquotedBlankBackupAnalyzeScalar(value);
  }
  return false;
};

/**
 * Normalize `snake_case` keys in a clean plain `backup`/`analyze` record in
 * key-order-independent fashion while preserving conflicting `snake_case` vs
 * `camelCase` entries and preserving canonical `'""'` / `"''"` / `"[]"` / `[]` / `{}`.
 */
export function normalizeBackupAnalyzeObjectRecord(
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
      defineSafeBackupAnalyzeProp(normalized, key, value);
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
      defineSafeBackupAnalyzeProp(normalized, camelKey, value);
    } else if (existingSkip && !nextSkip) {
      defineSafeBackupAnalyzeProp(normalized, camelKey, value);
    } else if (existing === null && nextSkip && typeof value === "string") {
      defineSafeBackupAnalyzeProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeBackupAnalyzeProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

/** True when a Map container has no extra/forbidden properties, non-string keys, or dirty values. */
export function isCleanStringKeyMap(
  mapVal: object & Iterable<[unknown, unknown]>,
): boolean {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenAdminOwnKeys(mapVal)
  ) {
    return false;
  }
  for (const [k, v] of mapVal) {
    if (
      typeof k !== "string" ||
      FORBIDDEN_ADMIN_OWN_KEYS.has(k) ||
      hasDirtyAdminValue(v, new WeakSet(), true, false)
    ) {
      return false;
    }
  }
  return true;
}

/** Copy a clean Map into a safe plain record. */
export function mapContainerToPlainRecord(
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    defineSafeBackupAnalyzeProp(obj, String(k), v);
  }
  return obj;
}

/** True when an input is a disallowed primitive, dirty/sparse container, non-plain object, or cyclic. */
export function isDirtyOrNonPlainBackupAnalyzeArg(val: unknown): boolean {
  if (isDisallowedAdminPrimitive(val)) {
    return true;
  }
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      hasSparseArrayHole(val) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  if (isSetContainer(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  if (isMapContainer(val)) {
    return (
      !isCleanStringKeyMap(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  return (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenAdminOwnKeys(val) ||
    hasDirtyAdminValue(val, new WeakSet(), true, false)
  );
}

/** Prune nullish or unquoted-blank aliases inside a single record when a non-blank sibling exists. */
export function pruneWithinBackupAnalyzeBlankGroups(
  rec: Record<string, unknown>,
  groups: readonly (readonly string[])[],
): void {
  for (const group of groups) {
    const hasNonBlank = group.some((k) => {
      if (!Object.hasOwn(rec, k)) return false;
      const u = unwrapSingleScalarOnly(rec[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    if (!hasNonBlank) continue;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      if (
        rec[k] === null ||
        rec[k] === undefined ||
        isUnquotedBlankBackupAnalyzeScalar(rec[k])
      ) {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
}

export function valuesEqualForBackupAnalyzeKey(
  key: string,
  a: unknown,
  b: unknown,
): boolean {
  const ua = unwrapSingleScalarOnly(a);
  const ub = unwrapSingleScalarOnly(b);
  if (Object.is(ua, ub)) {
    return true;
  }
  if (typeof ua !== "string" || typeof ub !== "string") {
    return false;
  }
  if (BACKUP_ALL_KEYS_SET.has(key)) {
    const na = stripBalancedPathQuotesAndTrim(ua);
    const nb = stripBalancedPathQuotesAndTrim(ub);
    return na !== "" && nb !== "" && na === nb;
  }
  if (ANALYZE_SCHEMA_KEYS_SET.has(key)) {
    const na = unquoteIdentifier(ua.trim()).trim();
    const nb = unquoteIdentifier(ub.trim()).trim();
    return na !== "" && nb !== "" && na === nb;
  }
  const ta = ua.trim();
  const tb = ub.trim();
  return ta !== "" && tb !== "" && ta === tb;
}

export type BackupAnalyzeMergeResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; error: string };

/** Merge clean option records for `backup`/`analyze` while rejecting conflicting non-nullish values. */
export function mergeBackupAnalyzeOptionRecords(
  records: readonly Record<string, unknown>[],
  allKnownKeysSet: ReadonlySet<string>,
  aliasGroups: readonly (readonly string[])[],
): BackupAnalyzeMergeResult {
  const merged: Record<string, unknown> = {};

  for (const rec of records) {
    if (hasForbiddenAdminOwnKeys(rec)) {
      return { ok: false, error: "Invalid options object" };
    }
    const normalized = normalizeBackupAnalyzeObjectRecord(rec, allKnownKeysSet);
    pruneWithinBackupAnalyzeBlankGroups(normalized, aliasGroups);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineSafeBackupAnalyzeProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!valuesEqualForBackupAnalyzeKey(k, existing, v)) {
        return {
          ok: false,
          error: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        };
      }
    }
  }

  return { ok: true, record: merged };
}

export const hasAnyKeyInSet = (
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean => {
  for (const k of keys) {
    if (Object.hasOwn(opts, k) && opts[k] !== undefined && opts[k] !== null) {
      return true;
    }
  }
  return false;
};

export const groupMatchesPositional = (
  canonKey: string,
  posVal: unknown,
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean => {
  for (const k of keys) {
    if (!Object.hasOwn(opts, k)) continue;
    const v = opts[k];
    if (v === undefined || v === null) continue;
    if (!valuesEqualForBackupAnalyzeKey(canonKey, posVal, v)) {
      return false;
    }
  }
  return true;
};
