/**
 * Shared Container, Snake-Case, Blank-Fallback & Conflict Helpers
 * for `sqlite_reindex` and `sqlite_wal`.
 *
 * Kept free of Zod imports so both `reindex-wal-preprocess.ts` and
 * `src/codemode/normalization/groups/admin/reindex-wal-*.ts` can share a
 * single authoritative contract for key-order-independent `snake_case`
 * collision retention, canonical `'""'`/`"''"`/`[]`/`{}` preservation,
 * and dirty/sparse container guards.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { hasForbiddenAdminOwnKeys } from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_KEYS,
  INVALID_ADMIN_INPUT,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";

export const REINDEX_TARGET_KEYS = [...ADMIN_TBL_KEYS, "collation"] as const;
export const REINDEX_TARGET_ALIAS_KEYS = REINDEX_TARGET_KEYS.filter(
  (k) => k !== "target",
);
export const REINDEX_SCHEMA_ALIAS_KEYS = ["database", "db", "alias"] as const;
export const REINDEX_ALL_KEYS = [
  ...REINDEX_TARGET_KEYS,
  ...ADMIN_SCH_KEYS,
] as const;

export const WAL_ACTION_KEYS = ["action", "operation"] as const;
export const WAL_MODE_KEYS = [
  "checkpointMode",
  "checkpoint_mode",
  "mode",
] as const;
export const WAL_ALL_KEYS = [
  ...ADMIN_SCH_KEYS,
  ...WAL_ACTION_KEYS,
  ...WAL_MODE_KEYS,
] as const;

export const REINDEX_TARGET_KEYS_SET: ReadonlySet<string> = new Set(
  REINDEX_TARGET_KEYS,
);
export const ADMIN_SCHEMA_KEYS_SET: ReadonlySet<string> = new Set(
  ADMIN_SCH_KEYS,
);
export const REINDEX_ALL_KEYS_SET: ReadonlySet<string> = new Set(
  REINDEX_ALL_KEYS,
);

export const WAL_ACTION_KEYS_SET: ReadonlySet<string> = new Set(
  WAL_ACTION_KEYS,
);
export const WAL_MODE_KEYS_SET: ReadonlySet<string> = new Set(WAL_MODE_KEYS);
export const WAL_ALL_KEYS_SET: ReadonlySet<string> = new Set(WAL_ALL_KEYS);

export const VALID_WAL_ACTIONS: ReadonlySet<string> = new Set([
  "status",
  "enable",
  "disable",
  "checkpoint",
]);
export const VALID_WAL_MODES: ReadonlySet<string> = new Set([
  "PASSIVE",
  "FULL",
  "RESTART",
  "TRUNCATE",
]);

export const REINDEX_ALIAS_MAP: Record<string, string> = {
  table: "target",
  tableName: "target",
  table_name: "target",
  tbl: "target",
  index: "target",
  indexName: "target",
  index_name: "target",
  name: "target",
  collation: "target",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const WAL_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  alias: "schema",
  db: "schema",
  mode: "checkpointMode",
  checkpoint_mode: "checkpointMode",
  operation: "action",
};

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const defineSafeReindexWalProp = (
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

export const hasSparseArrayHole = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

/** True only for unquoted blank strings (`""` / `"   "`), never `'""'`/`"''"`/`"[]"`/`[]`/`{}`. */
export const isUnquotedBlankScalar = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.trim() === "";
};

export const stripEnumQuotes = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

export const normTrim = (s: string): string => s.trim();
export const normSch = (s: string): string =>
  unquoteIdentifier(stripEnumQuotes(s)).trim();
export const normAction = (s: string): string => stripEnumQuotes(s).toLowerCase();
export const normMode = (s: string): string => stripEnumQuotes(s).toUpperCase();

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
 * Normalize `snake_case` keys in a clean plain `reindex`/`wal` record in
 * key-order-independent fashion while retaining conflicting `snake_case` vs
 * `camelCase` entries and preserving canonical `'""'` / `"''"` / `"[]"` / `[]` / `{}`.
 */
export const normalizeReindexWalObjectRecord = (
  arg: Record<string, unknown>,
  allKnownKeysSet: ReadonlySet<string>,
): Record<string, unknown> => {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];

  for (const [key, value] of Object.entries(arg)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) {
      continue;
    }
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_RECORD_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey) {
      defineSafeReindexWalProp(normalized, key, value);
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
      defineSafeReindexWalProp(normalized, camelKey, value);
    } else if (existingSkip && !nextSkip) {
      defineSafeReindexWalProp(normalized, camelKey, value);
    } else if (
      existing === null &&
      allKnownKeysSet.has(camelKey) &&
      isUnquotedBlankScalar(value)
    ) {
      defineSafeReindexWalProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeReindexWalProp(normalized, rawKey, value);
    }
  }

  return normalized;
};

export const valuesEqualForReindexWalKey = (
  key: string,
  a: unknown,
  b: unknown,
): boolean => {
  const ua = unwrapAdminScalarItem(a);
  const ub = unwrapAdminScalarItem(b);
  if (ua === INVALID_ADMIN_INPUT || ub === INVALID_ADMIN_INPUT) {
    return false;
  }
  if (Object.is(ua, ub)) {
    return true;
  }
  if (typeof ua !== "string" || typeof ub !== "string") {
    return false;
  }
  if (ADMIN_SCHEMA_KEYS_SET.has(key)) {
    const na = normSch(ua);
    const nb = normSch(ub);
    return na !== "" && nb !== "" && na === nb;
  }
  if (WAL_ACTION_KEYS_SET.has(key)) {
    const na = normAction(ua);
    const nb = normAction(ub);
    return na !== "" && nb !== "" && na === nb;
  }
  if (WAL_MODE_KEYS_SET.has(key)) {
    const na = normMode(ua);
    const nb = normMode(ub);
    return na !== "" && nb !== "" && na === nb;
  }
  const ta = ua.trim();
  const tb = ub.trim();
  return ta !== "" && tb !== "" && ta === tb;
};

export type ReindexWalMergeResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; error: string };

const pruneWithinRecordBlankGroups = (
  rec: Record<string, unknown>,
  groups: readonly (readonly string[])[],
): void => {
  for (const group of groups) {
    const hasNonBlank = group.some((k) => {
      if (!Object.hasOwn(rec, k)) return false;
      const u = unwrapAdminScalarItem(rec[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    if (!hasNonBlank) continue;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      if (
        rec[k] === null ||
        rec[k] === undefined ||
        isUnquotedBlankScalar(rec[k])
      ) {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
};

const assertReindexWalAliasGroupsConsistent = (
  merged: Record<string, unknown>,
  aliasGroups: readonly (readonly string[])[],
): string | undefined => {
  for (const group of aliasGroups) {
    const canonKey = group[0];
    if (canonKey === undefined) continue;
    const labelKey = REINDEX_TARGET_KEYS_SET.has(canonKey)
      ? "target"
      : canonKey;
    let firstVal: unknown;
    let hasFirst = false;
    for (const k of group) {
      if (!Object.hasOwn(merged, k)) continue;
      const v = merged[k];
      if (v === undefined || v === null) continue;
      if (!hasFirst) {
        firstVal = v;
        hasFirst = true;
      } else if (!valuesEqualForReindexWalKey(labelKey, firstVal, v)) {
        return `Conflicting options '${labelKey}' values: specify only one ${labelKey} or ensure they match`;
      }
    }
  }
  return undefined;
};

/** Merge clean option records for `reindex`/`wal` and reject conflicting/blank multi-record values. */
export const mergeReindexWalOptionRecords = (
  records: readonly Record<string, unknown>[],
  allKnownKeysSet: ReadonlySet<string>,
  aliasGroups: readonly (readonly string[])[],
): ReindexWalMergeResult => {
  const merged: Record<string, unknown> = {};
  const isMulti = records.length > 1;

  for (const rec of records) {
    if (hasForbiddenAdminOwnKeys(rec)) {
      return { ok: false, error: "Invalid options object" };
    }
    const normalized = normalizeReindexWalObjectRecord(rec, allKnownKeysSet);
    pruneWithinRecordBlankGroups(normalized, aliasGroups);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (
        isMulti &&
        v !== null &&
        allKnownKeysSet.has(k) &&
        isUnquotedBlankScalar(v)
      ) {
        return {
          ok: false,
          error: `Conflicting options '${k}' values: blank override is not permitted across multiple options objects`,
        };
      }
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineSafeReindexWalProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!valuesEqualForReindexWalKey(k, existing, v)) {
        return {
          ok: false,
          error: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        };
      }
    }
  }

  if (isMulti) {
    const groupErr = assertReindexWalAliasGroupsConsistent(merged, aliasGroups);
    if (groupErr !== undefined) {
      return { ok: false, error: groupErr };
    }
  }

  return { ok: true, record: merged };
};
