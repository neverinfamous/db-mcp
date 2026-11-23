/**
 * Conflict-Checking Merge, Deduplication, and Conflict-Group Helpers
 * for `sqlite_reindex` and `sqlite_wal`.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_KEYS,
  INVALID_ADMIN_INPUT,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";
import type { PragmaAliasConflictGroup } from "./pragma-preprocess.js";

export const REINDEX_TARGET_KEYS = [...ADMIN_TBL_KEYS, "collation"] as const;
const REINDEX_TARGET_ALIAS_KEYS = REINDEX_TARGET_KEYS.filter(
  (k) => k !== "target",
);
const SCHEMA_ALIAS_KEYS = ["database", "db", "alias"] as const;

export const WAL_ACTION_KEYS = ["action", "operation"] as const;
export const WAL_MODE_KEYS = [
  "checkpointMode",
  "checkpoint_mode",
  "mode",
] as const;

export const REINDEX_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "target",
    aliasKeys: REINDEX_TARGET_ALIAS_KEYS,
    label: "target",
  },
  { canonicalKey: "schema", aliasKeys: SCHEMA_ALIAS_KEYS, label: "schema" },
];

export const WAL_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  { canonicalKey: "action", aliasKeys: ["operation"], label: "action" },
  {
    canonicalKey: "checkpointMode",
    aliasKeys: ["checkpoint_mode", "mode"],
    label: "checkpointMode",
  },
  { canonicalKey: "schema", aliasKeys: SCHEMA_ALIAS_KEYS, label: "schema" },
];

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

export const REINDEX_MERGE_GROUPS = [
  { key: "target", keys: REINDEX_TARGET_KEYS, norm: normTrim },
  { key: "schema", keys: ADMIN_SCH_KEYS, norm: normSch },
] as const;

export const WAL_MERGE_GROUPS = [
  { key: "action", keys: WAL_ACTION_KEYS, norm: normAction },
  { key: "checkpointMode", keys: WAL_MODE_KEYS, norm: normMode },
  { key: "schema", keys: ADMIN_SCH_KEYS, norm: normSch },
] as const;

export const mergePositionalOptsChecked = (
  base: Record<string, unknown>,
  opts: Record<string, unknown>,
  groups: readonly {
    key: string;
    keys: readonly string[];
    norm: (s: string) => string;
  }[],
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  const next: Record<string, unknown> = { ...opts };
  for (const [k, posVal] of Object.entries(base)) {
    if (posVal === undefined || posVal === null) continue;
    const grp = groups.find((g) => g.key === k);
    const posUnwrapped = unwrapAdminScalarItem(posVal);
    const posStr =
      typeof posUnwrapped === "string" && posUnwrapped.trim() !== ""
        ? grp
          ? grp.norm(posUnwrapped)
          : posUnwrapped.trim()
        : undefined;
    if (grp !== undefined) {
      for (const aliasKey of grp.keys) {
        const optVal = opts[aliasKey];
        if (optVal === undefined || optVal === null) continue;
        const optUnwrapped = unwrapAdminScalarItem(optVal);
        if (typeof optUnwrapped === "string" && optUnwrapped.trim() === "") {
          continue;
        }
        const optStr =
          typeof optUnwrapped === "string"
            ? grp.norm(optUnwrapped)
            : undefined;
        if (
          !Object.is(posVal, optVal) &&
          (posStr === undefined || optStr === undefined || posStr !== optStr)
        ) {
          return INVALID_ADMIN_INPUT;
        }
      }
    }
    if (
      next[k] === undefined ||
      next[k] === null ||
      (typeof next[k] === "string" && next[k].trim() === "")
    ) {
      Object.defineProperty(next, k, {
        value: posVal,
        enumerable: true,
        writable: true,
        configurable: true,
      });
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
    if (k === canonicalKey || !(k in obj)) continue;
    const aliasVal = unwrapAdminScalarItem(obj[k]);
    if (typeof aliasVal === "string" && norm(aliasVal) === normCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
};
