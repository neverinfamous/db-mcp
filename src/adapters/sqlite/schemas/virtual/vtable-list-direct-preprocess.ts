/**
 * Direct MCP Input Preprocessing & Field Schemas for `sqlite_list_virtual_tables`
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, blank schema overrides, or undocumented `snake_case`
 * aliases, while preserving documented optional `null` -> `undefined` semantics
 * and documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "../admin/admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "../admin/backup-analyze-direct-preprocess.js";
import { INVALID_ADMIN_INPUT } from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "../admin/pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "../admin/pragma-preprocess.js";

const LIST_VTABLE_DIRECT_PATTERN_ALIAS_MAP: Record<string, string> = {
  filter: "pattern",
  like: "pattern",
  query: "pattern",
  search: "pattern",
  name: "pattern",
  tableName: "pattern",
  table: "pattern",
  tbl: "pattern",
  vtable: "pattern",
  virtualTable: "pattern",
  target: "pattern",
  where: "pattern",
  whereClause: "pattern",
};

const LIST_VTABLE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_VTABLE_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...LIST_VTABLE_DIRECT_PATTERN_ALIAS_MAP,
  ...LIST_VTABLE_DIRECT_SCH_ALIAS_MAP,
};

export const LIST_VTABLE_DIRECT_PATTERN_ALIASES = Object.keys(
  LIST_VTABLE_DIRECT_PATTERN_ALIAS_MAP,
);
const LIST_VTABLE_DIRECT_SCH_ALIASES = Object.keys(
  LIST_VTABLE_DIRECT_SCH_ALIAS_MAP,
);

/** Reject blank canonical `pattern` overrides when a pattern alias is also provided. */
export function rejectBlankVtablePatternOverride(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  const pat = data["pattern"];
  if (typeof pat !== "string" || pat.trim() !== "") {
    return;
  }
  const hasAlias = LIST_VTABLE_DIRECT_PATTERN_ALIASES.some(
    (aliasKey) => data[aliasKey] !== undefined,
  );
  if (hasAlias) {
    ctx.addIssue({
      code: "custom",
      path: ["pattern"],
      message: "Pattern cannot be empty when a pattern alias is provided",
    });
  }
}

const LIST_VTABLE_DIRECT_KEYS = [
  "pattern",
  ...LIST_VTABLE_DIRECT_PATTERN_ALIASES,
  "schema",
  ...LIST_VTABLE_DIRECT_SCH_ALIASES,
] as const;

const LIST_VTABLE_DIRECT_GROUPS = [
  { canonicalKey: "pattern", aliasKeys: LIST_VTABLE_DIRECT_PATTERN_ALIASES },
  { canonicalKey: "schema", aliasKeys: LIST_VTABLE_DIRECT_SCH_ALIASES },
] as const;

export const LIST_VTABLE_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "pattern",
      aliasKeys: LIST_VTABLE_DIRECT_PATTERN_ALIASES,
      label: "pattern",
    },
    {
      canonicalKey: "schema",
      aliasKeys: LIST_VTABLE_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

/** Direct MCP pattern field (literal string without container unwrapping). */
export const listVtableDirectPatternField = z
  .string()
  .max(1000, "Pattern is too long");

/** Direct MCP optional schema identifier preserving exact empty-schema validation message. */
export const listVtableDirectSchemaField = z
  .string()
  .trim()
  .min(1, "Schema name cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

/**
 * Direct MCP preprocessor for `sqlite_list_virtual_tables`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain objects, Symbols, own `__proto__`, and undocumented
 * `snake_case` keys, and resolves documented registration aliases literally.
 */
export function preprocessListVirtualTablesDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    LIST_VTABLE_DIRECT_KEYS,
    LIST_VTABLE_DIRECT_ALIAS_MAP,
    LIST_VTABLE_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      LIST_VTABLE_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}
