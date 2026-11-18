/**
 * Direct MCP Input Preprocessing & Field Schemas for Integrity Check and Optimize Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, numeric/boolean string coercions,
 * or undocumented snake_case aliases, while preserving documented optional
 * `null` -> `undefined` semantics and documented registration aliases.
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
} from "./backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "./backup-analyze-preprocess.js";

const INTEGRITY_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  table: "tableName",
  tbl: "tableName",
  target: "tableName",
  name: "tableName",
};

const INTEGRITY_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const INTEGRITY_DIRECT_MAX_ALIAS_MAP: Record<string, string> = {
  limit: "maxErrors",
  max: "maxErrors",
  maxResults: "maxErrors",
  maxRows: "maxErrors",
};

const INTEGRITY_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...INTEGRITY_DIRECT_TBL_ALIAS_MAP,
  ...INTEGRITY_DIRECT_SCH_ALIAS_MAP,
  ...INTEGRITY_DIRECT_MAX_ALIAS_MAP,
};

const INTEGRITY_DIRECT_TBL_ALIASES = Object.keys(INTEGRITY_DIRECT_TBL_ALIAS_MAP);
const INTEGRITY_DIRECT_SCH_ALIASES = Object.keys(INTEGRITY_DIRECT_SCH_ALIAS_MAP);
const INTEGRITY_DIRECT_MAX_ALIASES = Object.keys(INTEGRITY_DIRECT_MAX_ALIAS_MAP);
const INTEGRITY_DIRECT_KEYS = [
  "tableName",
  ...INTEGRITY_DIRECT_TBL_ALIASES,
  "schema",
  ...INTEGRITY_DIRECT_SCH_ALIASES,
  "maxErrors",
  ...INTEGRITY_DIRECT_MAX_ALIASES,
] as const;

const OPTIMIZE_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  index: "table",
  indexName: "table",
  name: "table",
};

const OPTIMIZE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const OPTIMIZE_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...OPTIMIZE_DIRECT_TBL_ALIAS_MAP,
  ...OPTIMIZE_DIRECT_SCH_ALIAS_MAP,
};

const OPTIMIZE_DIRECT_TBL_ALIASES = Object.keys(OPTIMIZE_DIRECT_TBL_ALIAS_MAP);
const OPTIMIZE_DIRECT_SCH_ALIASES = Object.keys(OPTIMIZE_DIRECT_SCH_ALIAS_MAP);
const OPTIMIZE_DIRECT_KEYS = [
  "table",
  ...OPTIMIZE_DIRECT_TBL_ALIASES,
  "schema",
  ...OPTIMIZE_DIRECT_SCH_ALIASES,
  "reindex",
  "analyze",
] as const;

const INDEX_STATS_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  name: "table",
};

const INDEX_STATS_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const INDEX_STATS_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...INDEX_STATS_DIRECT_TBL_ALIAS_MAP,
  ...INDEX_STATS_DIRECT_SCH_ALIAS_MAP,
  excludeSystem: "excludeSystemIndexes",
};

const INDEX_STATS_DIRECT_TBL_ALIASES = Object.keys(
  INDEX_STATS_DIRECT_TBL_ALIAS_MAP,
);
const INDEX_STATS_DIRECT_SCH_ALIASES = Object.keys(
  INDEX_STATS_DIRECT_SCH_ALIAS_MAP,
);
const INDEX_STATS_DIRECT_KEYS = [
  "table",
  ...INDEX_STATS_DIRECT_TBL_ALIASES,
  "schema",
  ...INDEX_STATS_DIRECT_SCH_ALIASES,
  "excludeSystemIndexes",
  "excludeSystem",
  "includeSystemIndexes",
  "includeSystem",
] as const;

/** Registration field helper preserving `integer` JSON Schema bounds & description while accepting JSON `null`. */
export const OptionalAdminIntegrityMaxErrors = z.preprocess(
  nullToUndefined,
  z.number().int().min(1).max(2147483647).optional(),
);

/** Registration field helper preserving `boolean` JSON Schema type & description while accepting JSON `null`. */
export const OptionalAdminBoolean = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/** Direct MCP `maxErrors` field (literal positive 32-bit integer without string/BigInt/container coercion). */
export const integrityDirectMaxErrorsField = z
  .number()
  .int()
  .min(1)
  .max(2147483647);

function preprocessDirectTargetSchemaRecord(
  rawVal: unknown,
  documentedKeys: readonly string[],
  aliasMap: Record<string, string>,
  targetKey: string,
  targetAliases: readonly string[],
  schemaAliases: readonly string[],
): unknown {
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
  const cleaned = omitNullishDocumentedKeys(safeObj, documentedKeys);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, targetKey, targetAliases);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", schemaAliases);
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
  stripBlankAliasesWhenCanonicalPopulated(resolved, targetKey, targetAliases);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", schemaAliases);
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_integrity_check`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys, and
 * resolves documented aliases literally without numeric string/BigInt coercions.
 */
export function preprocessIntegrityCheckDirectInput(rawVal: unknown): unknown {
  return preprocessDirectTargetSchemaRecord(
    rawVal,
    INTEGRITY_DIRECT_KEYS,
    INTEGRITY_DIRECT_ALIAS_MAP,
    "tableName",
    INTEGRITY_DIRECT_TBL_ALIASES,
    INTEGRITY_DIRECT_SCH_ALIASES,
  );
}

/**
 * Direct MCP preprocessor for `sqlite_optimize`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys, and
 * resolves documented aliases literally without boolean coercions.
 */
export function preprocessOptimizeDirectInput(rawVal: unknown): unknown {
  return preprocessDirectTargetSchemaRecord(
    rawVal,
    OPTIMIZE_DIRECT_KEYS,
    OPTIMIZE_DIRECT_ALIAS_MAP,
    "table",
    OPTIMIZE_DIRECT_TBL_ALIASES,
    OPTIMIZE_DIRECT_SCH_ALIASES,
  );
}

/**
 * Direct MCP preprocessor for `sqlite_index_stats`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys, resolves
 * documented aliases literally, and inverts literal boolean `includeSystem*` aliases.
 */
export function preprocessIndexStatsDirectInput(rawVal: unknown): unknown {
  const resolved = preprocessDirectTargetSchemaRecord(
    rawVal,
    INDEX_STATS_DIRECT_KEYS,
    INDEX_STATS_DIRECT_ALIAS_MAP,
    "table",
    INDEX_STATS_DIRECT_TBL_ALIASES,
    INDEX_STATS_DIRECT_SCH_ALIASES,
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  const hasRawInclude = "includeSystemIndexes" in resolved;
  const hasRawIncludeAlias = "includeSystem" in resolved;
  if (resolved["excludeSystemIndexes"] === undefined) {
    const inc = hasRawInclude
      ? resolved["includeSystemIndexes"]
      : resolved["includeSystem"];
    if (typeof inc === "boolean") {
      resolved["excludeSystemIndexes"] = !inc;
    }
  }
  if (
    (!hasRawInclude ||
      typeof resolved["includeSystemIndexes"] === "boolean") &&
    (!hasRawIncludeAlias || typeof resolved["includeSystem"] === "boolean")
  ) {
    Reflect.deleteProperty(resolved, "includeSystemIndexes");
    Reflect.deleteProperty(resolved, "includeSystem");
  }
  return resolved;
}
