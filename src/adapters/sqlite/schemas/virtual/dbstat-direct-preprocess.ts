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
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  omitNullishDocumentedKeys,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "../admin/backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "../admin/backup-analyze-preprocess.js";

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
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys, resolves
 * documented aliases literally, and inverts literal boolean `includeSystem*` aliases.
 */
export function preprocessDbStatDirectInput(rawVal: unknown): unknown {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, DBSTAT_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "table",
    DBSTAT_DIRECT_TBL_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "schema",
    DBSTAT_DIRECT_SCH_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    DBSTAT_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "table",
    DBSTAT_DIRECT_TBL_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "schema",
    DBSTAT_DIRECT_SCH_ALIASES,
  );

  const hasRawInclude = "includeSystemTables" in resolved;
  const hasRawIncludeAlias = "includeSystem" in resolved;
  if (resolved["excludeSystemTables"] === undefined) {
    const inc = hasRawInclude
      ? resolved["includeSystemTables"]
      : resolved["includeSystem"];
    if (typeof inc === "boolean") {
      resolved["excludeSystemTables"] = !inc;
    }
  }
  if (
    (!hasRawInclude ||
      typeof resolved["includeSystemTables"] === "boolean") &&
    (!hasRawIncludeAlias || typeof resolved["includeSystem"] === "boolean")
  ) {
    Reflect.deleteProperty(resolved, "includeSystemTables");
    Reflect.deleteProperty(resolved, "includeSystem");
  }
  return resolved;
}
