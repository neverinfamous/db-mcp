/**
 * Direct MCP Input Preprocessing & Field Schemas for Reindex and WAL Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, case folding, blank canonical
 * overrides, or undocumented snake_case aliases, while preserving documented
 * optional `null` -> `undefined` semantics and documented registration aliases.
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  analyzeDirectSchemaField,
  omitNullishDocumentedKeys,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
} from "./backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "./pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "./pragma-preprocess.js";

const REINDEX_DIRECT_TARGET_ALIAS_MAP: Record<string, string> = {
  table: "target",
  tableName: "target",
  tbl: "target",
  index: "target",
  indexName: "target",
  name: "target",
  collation: "target",
};

const REINDEX_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const REINDEX_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...REINDEX_DIRECT_TARGET_ALIAS_MAP,
  ...REINDEX_DIRECT_SCH_ALIAS_MAP,
};

const REINDEX_DIRECT_TARGET_ALIASES = Object.keys(
  REINDEX_DIRECT_TARGET_ALIAS_MAP,
);
const REINDEX_DIRECT_SCH_ALIASES = Object.keys(REINDEX_DIRECT_SCH_ALIAS_MAP);
const REINDEX_DIRECT_KEYS = [
  "target",
  ...REINDEX_DIRECT_TARGET_ALIASES,
  "schema",
  ...REINDEX_DIRECT_SCH_ALIASES,
] as const;

const REINDEX_DIRECT_GROUPS = [
  { canonicalKey: "target", aliasKeys: REINDEX_DIRECT_TARGET_ALIASES },
  { canonicalKey: "schema", aliasKeys: REINDEX_DIRECT_SCH_ALIASES },
] as const;

export const REINDEX_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "target",
      aliasKeys: REINDEX_DIRECT_TARGET_ALIASES,
      label: "target",
    },
    {
      canonicalKey: "schema",
      aliasKeys: REINDEX_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

/** Direct MCP target field for `sqlite_reindex` (literal string, no container unwrapping). */
export const reindexDirectTargetField = z
  .string()
  .trim()
  .min(1, "Target cannot be empty")
  .max(100, "Target name exceeds maximum allowed length of 100 characters");

function preprocessReindexWalDirectRecord(
  rawVal: unknown,
  documentedKeys: readonly string[],
  aliasMap: Record<string, string>,
  canonicalAliasGroups: readonly {
    canonicalKey: string;
    aliasKeys: readonly string[];
  }[],
): unknown {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), false)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, documentedKeys);
  for (const { canonicalKey, aliasKeys } of canonicalAliasGroups) {
    stripBlankAliasesWhenCanonicalPopulated(cleaned, canonicalKey, aliasKeys);
  }
  return resolveDocumentedAliasesMoved(cleaned, aliasMap);
}

/**
 * Direct MCP preprocessor for `sqlite_reindex`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`, undocumented `snake_case` keys, and blank
 * canonical overrides, and resolves documented aliases literally.
 */
export function preprocessReindexDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessReindexWalDirectRecord(
    rawVal,
    REINDEX_DIRECT_KEYS,
    REINDEX_DIRECT_ALIAS_MAP,
    REINDEX_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "target",
      REINDEX_DIRECT_TARGET_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      REINDEX_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}

const WAL_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  alias: "schema",
  db: "schema",
};

const WAL_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...WAL_DIRECT_SCH_ALIAS_MAP,
  operation: "action",
  mode: "checkpointMode",
};

const WAL_DIRECT_SCH_ALIASES = Object.keys(WAL_DIRECT_SCH_ALIAS_MAP);
const WAL_DIRECT_KEYS = [
  "schema",
  ...WAL_DIRECT_SCH_ALIASES,
  "action",
  "operation",
  "checkpointMode",
  "mode",
] as const;

const WAL_DIRECT_GROUPS = [
  { canonicalKey: "schema", aliasKeys: WAL_DIRECT_SCH_ALIASES },
  { canonicalKey: "action", aliasKeys: ["operation"] },
  { canonicalKey: "checkpointMode", aliasKeys: ["mode"] },
] as const;

export const WAL_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "action",
    aliasKeys: ["operation"],
    label: "action",
  },
  {
    canonicalKey: "checkpointMode",
    aliasKeys: ["mode"],
    label: "checkpointMode",
  },
  {
    canonicalKey: "schema",
    aliasKeys: WAL_DIRECT_SCH_ALIASES,
    label: "schema",
  },
];

/**
 * Direct MCP preprocessor for `sqlite_wal`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles,
 * undocumented `snake_case` keys, and blank canonical overrides, and resolves
 * documented aliases literally without quote stripping or case folding.
 */
export function preprocessWalDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  const resolved = preprocessReindexWalDirectRecord(
    rawVal,
    WAL_DIRECT_KEYS,
    WAL_DIRECT_ALIAS_MAP,
    WAL_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      WAL_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}

export { analyzeDirectSchemaField as walDirectSchemaField };
