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
  analyzeDirectSchemaField,
  omitNullishDocumentedKeys,
  preprocessDirectPlainAliasRecord,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
} from "./backup-analyze-preprocess.js";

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

/** Direct MCP target field for `sqlite_reindex` (literal string, no container unwrapping). */
export const reindexDirectTargetField = z
  .string()
  .trim()
  .min(1, "Target cannot be empty")
  .max(100, "Target name exceeds maximum allowed length of 100 characters");

/**
 * Direct MCP preprocessor for `sqlite_reindex`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`, undocumented `snake_case` keys, and blank
 * canonical overrides, and resolves documented aliases literally.
 */
export function preprocessReindexDirectInput(rawVal: unknown): unknown {
  return preprocessDirectPlainAliasRecord(
    rawVal,
    REINDEX_DIRECT_KEYS,
    REINDEX_DIRECT_ALIAS_MAP,
    REINDEX_DIRECT_GROUPS,
  );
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

/**
 * Direct MCP preprocessor for `sqlite_wal`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__`, undocumented `snake_case` keys,
 * and blank canonical overrides, and resolves documented aliases literally
 * without quote stripping or case folding.
 */
export function preprocessWalDirectInput(rawVal: unknown): unknown {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, WAL_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "schema",
    WAL_DIRECT_SCH_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "action", ["operation"]);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "checkpointMode", ["mode"]);
  const resolved = resolveDocumentedAliasesMoved(cleaned, WAL_DIRECT_ALIAS_MAP);
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "schema",
    WAL_DIRECT_SCH_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "action", ["operation"]);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "checkpointMode", ["mode"]);
  return resolved;
}

export { analyzeDirectSchemaField as walDirectSchemaField };
