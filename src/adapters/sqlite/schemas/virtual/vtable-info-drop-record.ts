/**
 * Key-Order-Independent Record Normalization & Multi-Record Merging Helpers
 * for `sqlite_virtual_table_info` and `sqlite_drop_virtual_table`.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { FORBIDDEN_ADMIN_OWN_KEYS } from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
} from "../admin/backup-analyze-preprocess.js";

/** Canonical + alias string keys representing the virtual table name. */
export const VTABLE_INFO_TABLE_KEYS = [
  "tableName",
  "table_name",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
] as const;

/** Alias boolean keys representing `ifExists`. */
export const VTABLE_DROP_IF_EXISTS_ALIASES = [
  "if_exists",
  "ignoreMissing",
  "ignore_missing",
] as const;

/** Canonical + alias boolean keys representing `ifExists`. */
export const VTABLE_DROP_IF_EXISTS_KEYS = [
  "ifExists",
  ...VTABLE_DROP_IF_EXISTS_ALIASES,
] as const;

export const VTABLE_TABLE_KEYS_SET = new Set<string>(VTABLE_INFO_TABLE_KEYS);
export const VTABLE_DROP_IF_EXISTS_SET = new Set<string>(
  VTABLE_DROP_IF_EXISTS_KEYS,
);
export const ADMIN_SCH_SET = new Set<string>(ADMIN_SCH_KEYS);
export const VTABLE_STRING_KEYS_SET = new Set<string>([
  ...VTABLE_INFO_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
]);

export const isUnquotedBlankVtableVal = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.trim() === "";
};

export const trimStringsEqual = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (typeof a === "string" && typeof b === "string" && a.trim() === b.trim());

export const vtableSchemaIdsEqual = (a: unknown, b: unknown): boolean =>
  trimStringsEqual(a, b) ||
  (typeof a === "string" &&
    typeof b === "string" &&
    unquoteIdentifier(a.trim()).trim() ===
      unquoteIdentifier(b.trim()).trim());

const defineSafeProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

/** Normalize `snake_case` keys in a clean vtable record in key-order-independent fashion. */
export function normalizeVtableSeqObject(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];
  for (const [key, value] of Object.entries(rec)) {
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(key)) continue;
    const camelKey = key.replace(/_([a-z])/g, (_, l: string) =>
      l.toUpperCase(),
    );
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(camelKey)) continue;
    if (key === camelKey) defineSafeProp(normalized, key, value);
    else snakeEntries.push([key, camelKey, value]);
  }
  for (const [rawKey, camelKey, value] of snakeEntries) {
    const existing = Object.hasOwn(normalized, camelKey)
      ? normalized[camelKey]
      : undefined;
    const isStr = VTABLE_STRING_KEYS_SET.has(camelKey);
    const nextSkip =
      value === undefined ||
      value === null ||
      (isStr && isUnquotedBlankVtableVal(value));
    const prevSkip =
      existing === undefined ||
      existing === null ||
      (isStr && isUnquotedBlankVtableVal(existing));
    if (
      !Object.hasOwn(normalized, camelKey) ||
      existing === undefined ||
      (prevSkip && !nextSkip)
    ) {
      defineSafeProp(normalized, camelKey, value);
    } else if (existing === null && isStr && isUnquotedBlankVtableVal(value)) {
      defineSafeProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeProp(normalized, rawKey, value);
    }
  }
  return normalized;
}

const hasCrossRecordBlankConflict = (
  merged: Record<string, unknown>,
  incoming: Record<string, unknown>,
  group: ReadonlySet<string>,
): boolean => {
  let mergedHasAny = false;
  let mergedHasBlank = false;
  for (const [k, v] of Object.entries(merged)) {
    if (!group.has(k) || v === undefined || v === null) continue;
    mergedHasAny = true;
    if (isUnquotedBlankVtableVal(v)) mergedHasBlank = true;
  }
  if (!mergedHasAny) return false;
  for (const [k, v] of Object.entries(incoming)) {
    if (!group.has(k) || v === undefined || v === null) continue;
    if (mergedHasBlank || isUnquotedBlankVtableVal(v)) return true;
  }
  return false;
};

const vtableFieldValuesMatch = (
  key: string,
  prev: unknown,
  next: unknown,
  coerceBool: (rawVal: unknown) => unknown,
): boolean => {
  if (VTABLE_DROP_IF_EXISTS_SET.has(key)) {
    const bPrev = coerceBool(prev);
    const bNext = coerceBool(next);
    return (
      typeof bPrev === "boolean" &&
      typeof bNext === "boolean" &&
      Object.is(bPrev, bNext)
    );
  }
  if (VTABLE_TABLE_KEYS_SET.has(key)) {
    return (
      !isUnquotedBlankVtableVal(prev) &&
      !isUnquotedBlankVtableVal(next) &&
      trimStringsEqual(prev, next)
    );
  }
  if (ADMIN_SCH_SET.has(key)) {
    return (
      !isUnquotedBlankVtableVal(prev) &&
      !isUnquotedBlankVtableVal(next) &&
      vtableSchemaIdsEqual(prev, next)
    );
  }
  return Object.is(prev, next) || trimStringsEqual(prev, next);
};

const assertMergedVtableGroupsValid = (
  merged: Record<string, unknown>,
  multiRecord: boolean,
  isDrop: boolean,
  coerceBool: (rawVal: unknown) => unknown,
): string | undefined => {
  const groups: readonly (readonly string[])[] = isDrop
    ? [VTABLE_INFO_TABLE_KEYS, ADMIN_SCH_KEYS, VTABLE_DROP_IF_EXISTS_KEYS]
    : [VTABLE_INFO_TABLE_KEYS, ADMIN_SCH_KEYS];
  for (const keys of groups) {
    let firstVal: unknown;
    let firstKey = "";
    for (const k of keys) {
      if (!Object.hasOwn(merged, k)) continue;
      const v = merged[k];
      if (v === undefined || v === null) continue;
      if (firstKey === "") {
        firstVal = v;
        firstKey = k;
      } else if (!vtableFieldValuesMatch(k, firstVal, v, coerceBool)) {
        return `Conflicting options '${firstKey}' and '${k}' values: specify only one or ensure they match`;
      }
    }
  }
  const hasPopulatedTable = VTABLE_INFO_TABLE_KEYS.some(
    (k) =>
      Object.hasOwn(merged, k) &&
      merged[k] !== undefined &&
      merged[k] !== null &&
      !isUnquotedBlankVtableVal(merged[k]),
  );
  if (multiRecord && hasPopulatedTable) {
    for (const k of ADMIN_SCH_KEYS) {
      const v = merged[k];
      if (v !== undefined && v !== null && isUnquotedBlankVtableVal(v)) {
        return "Conflicting options 'schema' values: blank schema alias override is not permitted across options objects";
      }
    }
  }
  return undefined;
};

/** Merge one or more plain vtable option records with strict cross-record blank & alias conflict rejection. */
export function mergeVtableOptionRecordsChecked(
  records: readonly Record<string, unknown>[],
  isDrop: boolean,
  coerceBool: (rawVal: unknown) => unknown,
): { ok: true; record: Record<string, unknown> } | { ok: false; reason: string } {
  const merged: Record<string, unknown> = {};
  for (const rawRec of records) {
    const stripped = stripBlankAliasGroups(normalizeVtableSeqObject(rawRec), [
      VTABLE_INFO_TABLE_KEYS,
      ADMIN_SCH_KEYS,
    ]);
    if (!isRecord(stripped)) {
      return { ok: false, reason: "Invalid virtual table options object" };
    }
    const rec = stripped;
    if (
      hasCrossRecordBlankConflict(merged, rec, VTABLE_TABLE_KEYS_SET) ||
      hasCrossRecordBlankConflict(merged, rec, ADMIN_SCH_SET)
    ) {
      return {
        ok: false,
        reason:
          "Conflicting options values: blank alias override is not permitted across options objects",
      };
    }
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      if (!Object.hasOwn(merged, k) || merged[k] === undefined || merged[k] === null) {
        defineSafeProp(merged, k, v);
      } else if (v !== null && !vtableFieldValuesMatch(k, merged[k], v, coerceBool)) {
        return {
          ok: false,
          reason: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        };
      }
    }
  }
  const groupErr = assertMergedVtableGroupsValid(
    merged,
    records.length > 1,
    isDrop,
    coerceBool,
  );
  return groupErr !== undefined
    ? { ok: false, reason: groupErr }
    : { ok: true, record: merged };
}
