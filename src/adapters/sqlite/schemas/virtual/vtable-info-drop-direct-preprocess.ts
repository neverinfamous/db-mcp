/**
 * Direct MCP Input Preprocessing & Field Schemas for `sqlite_virtual_table_info`
 * and `sqlite_drop_virtual_table`.
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, blank canonical overrides, blank schema-alias pruning,
 * boolean string/numeric/BigInt coercions, or undocumented `snake_case` keys,
 * while preserving documented optional `null` -> `undefined` semantics and
 * documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "../admin/admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "../admin/backup-analyze-direct-preprocess.js";
import { INVALID_ADMIN_INPUT } from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "../admin/pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "../admin/pragma-preprocess.js";

const VTABLE_INFO_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  table: "tableName",
  tbl: "tableName",
  name: "tableName",
  vtable: "tableName",
  virtualTable: "tableName",
  target: "tableName",
};

const VTABLE_INFO_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const VTABLE_INFO_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...VTABLE_INFO_DIRECT_TBL_ALIAS_MAP,
  ...VTABLE_INFO_DIRECT_SCH_ALIAS_MAP,
};

const VTABLE_DROP_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...VTABLE_INFO_DIRECT_ALIAS_MAP,
  ignoreMissing: "ifExists",
};

const VTABLE_INFO_DIRECT_TBL_ALIASES = Object.keys(
  VTABLE_INFO_DIRECT_TBL_ALIAS_MAP,
);
const VTABLE_INFO_DIRECT_SCH_ALIASES = Object.keys(
  VTABLE_INFO_DIRECT_SCH_ALIAS_MAP,
);

const VTABLE_INFO_DIRECT_KEYS = [
  "tableName",
  ...VTABLE_INFO_DIRECT_TBL_ALIASES,
  "schema",
  ...VTABLE_INFO_DIRECT_SCH_ALIASES,
] as const;

const VTABLE_DROP_DIRECT_KEYS = [
  ...VTABLE_INFO_DIRECT_KEYS,
  "ifExists",
  "ignoreMissing",
] as const;

const VTABLE_INFO_DIRECT_GROUPS = [
  { canonicalKey: "tableName", aliasKeys: VTABLE_INFO_DIRECT_TBL_ALIASES },
  { canonicalKey: "schema", aliasKeys: VTABLE_INFO_DIRECT_SCH_ALIASES },
] as const;

export const VTABLE_INFO_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: VTABLE_INFO_DIRECT_TBL_ALIASES,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: VTABLE_INFO_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

export const VTABLE_DROP_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    ...VTABLE_INFO_DIRECT_CONFLICT_GROUPS,
    {
      canonicalKey: "ifExists",
      aliasKeys: ["ignoreMissing"],
      label: "ifExists",
    },
  ];

/** Direct MCP required virtual table name field (literal string without container unwrapping). */
export const vtableInfoDropDirectTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

function deduplicateVtableDirectStringAliases(resolved: unknown): unknown {
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "tableName",
      VTABLE_INFO_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      VTABLE_INFO_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_virtual_table_info`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys,
 * and resolves documented registration aliases literally.
 */
export function preprocessVirtualTableInfoDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  return deduplicateVtableDirectStringAliases(
    preprocessDirectPlainAliasRecord(
      rawVal,
      VTABLE_INFO_DIRECT_KEYS,
      VTABLE_INFO_DIRECT_ALIAS_MAP,
      VTABLE_INFO_DIRECT_GROUPS,
    ),
  );
}

/**
 * Direct MCP preprocessor for `sqlite_drop_virtual_table`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys,
 * and resolves documented registration aliases literally without boolean coercions.
 */
export function preprocessDropVirtualTableDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  return deduplicateVtableDirectStringAliases(
    preprocessDirectPlainAliasRecord(
      rawVal,
      VTABLE_DROP_DIRECT_KEYS,
      VTABLE_DROP_DIRECT_ALIAS_MAP,
      VTABLE_INFO_DIRECT_GROUPS,
    ),
  );
}
