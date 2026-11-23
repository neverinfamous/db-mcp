/**
 * Shared Code Mode Record Normalization, Coercion & Conflict-Checked Merging
 * for PRAGMA Admin Tools (`pragmaOptimize`, `pragmaSettings`, `pragmaTableInfo`)
 */

import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import { isUnquotedBlankScalar, unwrapCleanSlotStrict } from "./integrity-optimize-record.js";
import {
  defineProp,
  identifiersEqual,
  isBlankLiteral,
  isDirtyContainerOrSparse,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  SCHEMA_KEYS,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";

export const PRAGMA_VALUE_KEYS: ReadonlySet<string> = new Set([
  "value",
  "newValue",
  "new_value",
  "val",
]);

/** Normalize numeric/BigInt/-0 mask scalars for equality comparisons. */
export const coerceOptimizeMaskCmp = (rawVal: unknown): unknown => {
  if (typeof rawVal === "bigint") {
    const num = Number(rawVal);
    return Number.isSafeInteger(num) ? num : rawVal;
  }
  if (typeof rawVal === "number") {
    return Object.is(rawVal, -0) ? 0 : rawVal;
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return rawVal;
};

/** Normalize scalar BigInt/-0 for PRAGMA value equality comparisons. */
export const coercePragmaValueCmp = (rawVal: unknown): unknown => {
  if (typeof rawVal === "bigint") {
    const num = Number(rawVal);
    return Number.isSafeInteger(num) ? num : rawVal;
  }
  if (typeof rawVal === "number") {
    return Object.is(rawVal, -0) ? 0 : rawVal;
  }
  return rawVal;
};

/** True when an argument is a dirty/sparse container or non-plain object. */
export const isDirtyOrNonPlainArg = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isSetObj(val) || isMapObj(val)) {
    return isDirtyContainerOrSparse(val);
  }
  return !isPlainArgRecord(val);
};

/** Partition unwrapped Code Mode arguments into plain options records and positional values. */
export function partitionRecordsAndPositionals(items: readonly unknown[]): {
  records: Record<string, unknown>[];
  positionals: unknown[];
} {
  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of items) {
    if (isPlainArgRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }
  return { records, positionals };
}

/** Return true when at least one key in `keys` is populated on `opts`. */
export function hasPopulatedKey(
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
  allowBlankString: boolean,
): boolean {
  for (const k of keys) {
    if (!Object.hasOwn(opts, k)) {
      continue;
    }
    const v = opts[k];
    if (v === undefined || v === null) {
      continue;
    }
    if (!allowBlankString && isUnquotedBlankScalar(v)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Normalize an options object for PRAGMA tools in key-order-independent fashion,
 * preserving conflicting `snake_case` values (including quoted-empty strings and
 * blank value overrides) while folding nullish/unquoted-blank string fallbacks.
 */
export function normalizePragmaObjectArg(
  arg: Record<string, unknown>,
  stringCamelKeys: ReadonlySet<string>,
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
    const isStrField = stringCamelKeys.has(camelKey);
    const isSkippable =
      value === undefined ||
      value === null ||
      (isStrField && isUnquotedBlankScalar(value));
    const existingSkippable =
      existing === undefined ||
      existing === null ||
      (isStrField && isUnquotedBlankScalar(existing));

    if (!hasExisting || existing === undefined) {
      defineProp(normalized, camelKey, value);
    } else if (existingSkippable && !isSkippable) {
      defineProp(normalized, camelKey, value);
    } else if (
      existing === null &&
      isStrField &&
      isUnquotedBlankScalar(value)
    ) {
      defineProp(normalized, camelKey, value);
    } else if (!isSkippable && !Object.is(existing, value)) {
      defineProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

const isSingleNonBlankStringScalar = (val: unknown): boolean => {
  if (typeof val === "string") {
    return val.trim() !== "";
  }
  if (Array.isArray(val)) {
    return (
      val.length === 1 &&
      !isSparseArray(val) &&
      !hasExtraContainerProperties(val, true) &&
      !hasForbiddenAdminOwnKeys(val) &&
      typeof val[0] === "string" &&
      val[0].trim() !== ""
    );
  }
  if (isSetObj(val)) {
    if (hasExtraContainerProperties(val, false) || hasForbiddenAdminOwnKeys(val)) {
      return false;
    }
    const items = Array.from(val);
    return (
      items.length === 1 &&
      typeof items[0] === "string" &&
      items[0].trim() !== ""
    );
  }
  return false;
};

/** Prune nullish/unquoted-blank siblings within a single record when a non-blank sibling exists. */
export const pruneRecordBlankStringGroups = (
  rec: Record<string, unknown>,
  groups: readonly ReadonlySet<string>[],
): void => {
  for (const group of groups) {
    let hasNonBlank = false;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      if (isSingleNonBlankStringScalar(rec[k])) {
        hasNonBlank = true;
        break;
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

const unwrapSingleStringScalar = (val: unknown): unknown => {
  const unwrapped = unwrapCleanSlotStrict(val);
  return typeof unwrapped === "string" ? unwrapped : val;
};

/** Compare normalized option values for PRAGMA/admin alias consistency. */
export const pragmaOptionValuesMatch = (
  key: string,
  a: unknown,
  b: unknown,
  stringCamelKeys: ReadonlySet<string>,
  isOptimize: boolean,
): boolean => {
  const ua = unwrapSingleStringScalar(a);
  const ub = unwrapSingleStringScalar(b);
  if (Object.is(ua, ub)) {
    return true;
  }
  if (stringCamelKeys.has(key)) {
    if (isUnquotedBlankScalar(ua) || isUnquotedBlankScalar(ub)) {
      return isUnquotedBlankScalar(ua) && isUnquotedBlankScalar(ub);
    }
    return SCHEMA_KEYS.has(key) ? identifiersEqual(ua, ub) : valuesTrimEqual(ua, ub);
  }
  if (isOptimize && key === "mask") {
    return Object.is(coerceOptimizeMaskCmp(ua), coerceOptimizeMaskCmp(ub));
  }
  if (!isOptimize && PRAGMA_VALUE_KEYS.has(key)) {
    return Object.is(coercePragmaValueCmp(ua), coercePragmaValueCmp(ub));
  }
  return false;
};

/** Reject conflicting non-nullish values across alias groups in a merged record. */
export const assertAliasGroupsConsistent = (
  merged: Record<string, unknown>,
  aliasGroups: readonly ReadonlySet<string>[],
  stringCamelKeys: ReadonlySet<string>,
  isOptimize: boolean,
): void => {
  for (const group of aliasGroups) {
    const canonKey = group.values().next().value;
    if (canonKey === undefined) continue;
    let firstVal: unknown;
    let hasFirst = false;
    for (const k of group) {
      if (!Object.hasOwn(merged, k)) continue;
      const v = merged[k];
      if (v === undefined || v === null) continue;
      if (!hasFirst) {
        firstVal = v;
        hasFirst = true;
      } else if (
        !pragmaOptionValuesMatch(canonKey, firstVal, v, stringCamelKeys, isOptimize)
      ) {
        throw new ValidationError(
          `Conflicting options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
        );
      }
    }
  }
};

/** Merge multiple plain PRAGMA options records, pruning single-record blank siblings and rejecting cross-record conflicts. */
export function mergePragmaOptionRecords(
  records: readonly Record<string, unknown>[],
  stringCamelKeys: ReadonlySet<string>,
  isOptimize: boolean,
  aliasGroups?: readonly ReadonlySet<string>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const stringGroups =
    aliasGroups?.filter((g) => g !== PRAGMA_VALUE_KEYS) ?? [];

  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, stringCamelKeys);
    if (stringGroups.length > 0) {
      pruneRecordBlankStringGroups(normalized, stringGroups);
    }
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      const hasPrev = Object.hasOwn(merged, k);
      const prev = hasPrev ? merged[k] : undefined;
      if (!hasPrev || prev === undefined || prev === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!pragmaOptionValuesMatch(k, prev, v, stringCamelKeys, isOptimize)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }

  if (aliasGroups !== undefined && aliasGroups.length > 0) {
    assertAliasGroupsConsistent(merged, aliasGroups, stringCamelKeys, isOptimize);
  }
  return merged;
}

/** Reject blank string positional when a corresponding alias key in `opts` is non-blank. */
export function assertBlankPositionalDoesNotConflict(
  canonKey: string,
  posVal: unknown,
  opts: Record<string, unknown>,
  groupKeys: ReadonlySet<string>,
): void {
  if (
    posVal !== undefined &&
    posVal !== null &&
    isBlankLiteral(posVal) &&
    hasPopulatedKey(opts, groupKeys, false)
  ) {
    throw new ValidationError(
      `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
    );
  }
}
