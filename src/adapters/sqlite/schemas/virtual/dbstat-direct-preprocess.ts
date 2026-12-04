/**
 * Direct MCP Input Preprocessing & Field Schemas for `sqlite_dbstat`
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, numeric/boolean string/BigInt coercions, blank
 * canonical alias overrides, or undocumented `snake_case` keys, while
 * preserving documented optional `null` -> `undefined` semantics and
 * documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "../admin/admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "../admin/backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "../admin/pragma-direct-preprocess.js";

const DBSTAT_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  name: "table",
};

const DBSTAT_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DBSTAT_DIRECT_SUM_ALIAS_MAP: Record<string, string> = {
  summary: "summarize",
  aggregate: "summarize",
  group: "summarize",
};

const DBSTAT_DIRECT_LIM_ALIAS_MAP: Record<string, string> = {
  maxRows: "limit",
  max: "limit",
  maxResults: "limit",
};

const DBSTAT_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...DBSTAT_DIRECT_TBL_ALIAS_MAP,
  ...DBSTAT_DIRECT_SCH_ALIAS_MAP,
  ...DBSTAT_DIRECT_SUM_ALIAS_MAP,
  ...DBSTAT_DIRECT_LIM_ALIAS_MAP,
  excludeSystem: "excludeSystemTables",
};

const DBSTAT_DIRECT_TBL_ALIASES = Object.keys(DBSTAT_DIRECT_TBL_ALIAS_MAP);
const DBSTAT_DIRECT_SCH_ALIASES = Object.keys(DBSTAT_DIRECT_SCH_ALIAS_MAP);

const DBSTAT_DIRECT_KEYS = [
  "table",
  ...DBSTAT_DIRECT_TBL_ALIASES,
  "schema",
  ...DBSTAT_DIRECT_SCH_ALIASES,
  "summarize",
  ...Object.keys(DBSTAT_DIRECT_SUM_ALIAS_MAP),
  "limit",
  ...Object.keys(DBSTAT_DIRECT_LIM_ALIAS_MAP),
  "excludeSystemTables",
  "excludeSystem",
  "includeSystemTables",
  "includeSystem",
] as const;

/** Registration integer field helper for `sqlite_dbstat` `limit` accepting JSON `null` without string/BigInt/container coercions. */
export const OptionalAdminDbStatLimit = z.preprocess(
  nullToUndefined,
  z
    .number()
    .int()
    .min(1, "Limit must be at least 1")
    .max(10000, "Limit cannot exceed 10000")
    .optional(),
);

/** Direct MCP `limit` field (literal positive integer 1..10000). */
export const dbstatDirectLimitField = z
  .number()
  .int()
  .min(1, "Limit must be at least 1")
  .max(10000, "Limit cannot exceed 10000");

/** Direct MCP optional schema identifier preserving exact empty-schema validation message. */
export const dbstatDirectSchemaField = z
  .string()
  .trim()
  .min(1, "Schema name cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

/**
 * Direct MCP preprocessor for `sqlite_dbstat`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and undocumented
 * `snake_case` keys, resolves documented aliases literally, and inverts literal boolean
 * `includeSystem*` aliases.
 */
export function preprocessDbStatDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    DBSTAT_DIRECT_KEYS,
    DBSTAT_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "table", aliasKeys: DBSTAT_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: DBSTAT_DIRECT_SCH_ALIASES },
    ],
  );
  if (!isRecord(resolved)) {
    return resolved;
  }

  deduplicateMatchingDirectStringAliases(
    resolved,
    "table",
    DBSTAT_DIRECT_TBL_ALIASES,
  );
  deduplicateMatchingDirectStringAliases(
    resolved,
    "schema",
    DBSTAT_DIRECT_SCH_ALIASES,
  );

  let promotedIncludeKey: string | undefined;
  if (resolved["excludeSystemTables"] === undefined) {
    for (const key of ["includeSystemTables", "includeSystem"] as const) {
      const val = resolved[key];
      if (typeof val === "boolean") {
        resolved["excludeSystemTables"] = !val;
        promotedIncludeKey = key;
        Reflect.deleteProperty(resolved, key);
        break;
      }
    }
  }
  const canonExclude = resolved["excludeSystemTables"];
  if (typeof canonExclude === "boolean") {
    for (const key of ["includeSystemTables", "includeSystem"] as const) {
      if (key === promotedIncludeKey || !(key in resolved)) {
        continue;
      }
      const val = resolved[key];
      if (typeof val === "boolean" && val === !canonExclude) {
        Reflect.deleteProperty(resolved, key);
      }
    }
  }
  return resolved;
}
