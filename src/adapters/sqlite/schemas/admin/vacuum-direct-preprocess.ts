/**
 * Direct MCP Input Preprocessing & Field Schemas for `sqlite_vacuum`
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, boolean string/numeric/BigInt coercions, or blank
 * canonical overrides, while preserving documented optional `null` -> `undefined`
 * semantics and documented registration aliases.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "./admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "./backup-analyze-direct-preprocess.js";
import { INVALID_ADMIN_INPUT } from "./backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "./pragma-direct-preprocess.js";

const VACUUM_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  alias: "schema",
  db: "schema",
};

const VACUUM_DIRECT_SCH_ALIASES = Object.keys(VACUUM_DIRECT_SCH_ALIAS_MAP);
const VACUUM_DIRECT_KEYS = [
  "schema",
  ...VACUUM_DIRECT_SCH_ALIASES,
  "analyze",
] as const;

const VACUUM_DIRECT_GROUPS = [
  { canonicalKey: "schema", aliasKeys: VACUUM_DIRECT_SCH_ALIASES },
] as const;

/**
 * Direct MCP preprocessor for `sqlite_vacuum`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain objects, Symbols, and own `__proto__`, and resolves
 * documented aliases literally without boolean/string/BigInt coercions.
 */
export function preprocessVacuumDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    VACUUM_DIRECT_KEYS,
    VACUUM_DIRECT_SCH_ALIAS_MAP,
    VACUUM_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      VACUUM_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}
