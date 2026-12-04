/**
 * Conflict-Checking Merge, Deduplication, and Conflict-Group Helpers
 * for `sqlite_reindex` and `sqlite_wal`.
 */

import {
  ADMIN_SCH_KEYS,
  INVALID_ADMIN_INPUT,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";
import type { PragmaAliasConflictGroup } from "./pragma-preprocess.js";
import {
  defineSafeReindexWalProp,
  normAction,
  normMode,
  normSch,
  normTrim,
  REINDEX_SCHEMA_ALIAS_KEYS,
  REINDEX_TARGET_ALIAS_KEYS,
  REINDEX_TARGET_KEYS,
  stripEnumQuotes,
  valuesEqualForReindexWalKey,
  WAL_ACTION_KEYS,
  WAL_MODE_KEYS,
} from "./reindex-wal-container.js";

export {
  normAction,
  normMode,
  normSch,
  normTrim,
  REINDEX_TARGET_KEYS,
  stripEnumQuotes,
  WAL_ACTION_KEYS,
  WAL_MODE_KEYS,
};

export const REINDEX_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "target",
    aliasKeys: REINDEX_TARGET_ALIAS_KEYS,
    label: "target",
  },
  {
    canonicalKey: "schema",
    aliasKeys: REINDEX_SCHEMA_ALIAS_KEYS,
    label: "schema",
  },
];

export const WAL_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  { canonicalKey: "action", aliasKeys: ["operation"], label: "action" },
  {
    canonicalKey: "checkpointMode",
    aliasKeys: ["checkpoint_mode", "mode"],
    label: "checkpointMode",
  },
  {
    canonicalKey: "schema",
    aliasKeys: REINDEX_SCHEMA_ALIAS_KEYS,
    label: "schema",
  },
];

export const REINDEX_MERGE_GROUPS = [
  { key: "target", keys: REINDEX_TARGET_KEYS, norm: normTrim },
  { key: "schema", keys: ADMIN_SCH_KEYS, norm: normSch },
] as const;

export const WAL_MERGE_GROUPS = [
  { key: "action", keys: WAL_ACTION_KEYS, norm: normAction },
  { key: "checkpointMode", keys: WAL_MODE_KEYS, norm: normMode },
  { key: "schema", keys: ADMIN_SCH_KEYS, norm: normSch },
] as const;

const pruneWithinOptsBlankGroups = (
  obj: Record<string, unknown>,
  groups: readonly { keys: readonly string[] }[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...obj };
  for (const grp of groups) {
    const hasNonBlank = grp.keys.some((k) => {
      if (!Object.hasOwn(copy, k)) return false;
      const u = unwrapAdminScalarItem(copy[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    if (!hasNonBlank) continue;
    for (const k of grp.keys) {
      if (!Object.hasOwn(copy, k)) continue;
      const u = unwrapAdminScalarItem(copy[k]);
      if (
        copy[k] === null ||
        copy[k] === undefined ||
        (typeof u === "string" && u.trim() === "")
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return copy;
};

export const mergePositionalOptsChecked = (
  base: Record<string, unknown>,
  opts: Record<string, unknown>,
  groups: readonly {
    key: string;
    keys: readonly string[];
    norm: (s: string) => string;
  }[],
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  const prunedOpts = pruneWithinOptsBlankGroups(opts, groups);
  const next: Record<string, unknown> = { ...prunedOpts };
  for (const [k, posVal] of Object.entries(base)) {
    if (posVal === undefined || posVal === null) continue;
    const grp = groups.find((g) => g.key === k);
    if (grp !== undefined) {
      for (const aliasKey of grp.keys) {
        if (!Object.hasOwn(prunedOpts, aliasKey)) continue;
        const optVal = prunedOpts[aliasKey];
        if (optVal === undefined || optVal === null) continue;
        if (!valuesEqualForReindexWalKey(k, posVal, optVal)) {
          return INVALID_ADMIN_INPUT;
        }
      }
    }
    if (!Object.hasOwn(next, k) || next[k] === undefined || next[k] === null) {
      defineSafeReindexWalProp(next, k, posVal);
    }
  }
  return next;
};

export const deduplicateNormalizedAliases = (
  obj: Record<string, unknown>,
  canonicalKey: string,
  keys: readonly string[],
  norm: (s: string) => string,
): void => {
  const canon = unwrapAdminScalarItem(obj[canonicalKey]);
  if (typeof canon !== "string" || canon.trim() === "") return;
  const normCanon = norm(canon);
  for (const k of keys) {
    if (k === canonicalKey || !Object.hasOwn(obj, k)) continue;
    const aliasVal = unwrapAdminScalarItem(obj[k]);
    if (typeof aliasVal === "string" && norm(aliasVal) === normCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
};
