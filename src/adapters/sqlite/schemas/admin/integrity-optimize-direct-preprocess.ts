/**
 * Direct MCP Input Preprocessing & Field Schemas for Integrity Check and Optimize Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, numeric/boolean string coercions,
 * or undocumented snake_case aliases, while preserving documented optional
 * `null` -> `undefined` semantics and documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "./admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "./backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "./pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "./pragma-preprocess.js";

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

export const INTEGRITY_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: INTEGRITY_DIRECT_TBL_ALIASES,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: INTEGRITY_DIRECT_SCH_ALIASES,
      label: "schema",
    },
    {
      canonicalKey: "maxErrors",
      aliasKeys: INTEGRITY_DIRECT_MAX_ALIASES,
      label: "maxErrors",
    },
  ];

export const OPTIMIZE_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "table",
      aliasKeys: OPTIMIZE_DIRECT_TBL_ALIASES,
      label: "table",
    },
    {
      canonicalKey: "schema",
      aliasKeys: OPTIMIZE_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

function deduplicateMatchingDirectMaxAliases(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canon = obj[canonicalKey];
  if (typeof canon === "number" && Object.is(canon, -0)) {
    obj[canonicalKey] = 0;
  }
  const normalizedCanon = obj[canonicalKey];
  if (typeof normalizedCanon !== "number") {
    return;
  }
  for (const k of aliasKeys) {
    const aliasVal = obj[k];
    if (typeof aliasVal === "number") {
      const normalizedAlias = Object.is(aliasVal, -0) ? 0 : aliasVal;
      if (Object.is(normalizedAlias, normalizedCanon)) {
        Reflect.deleteProperty(obj, k);
      }
    }
  }
}

/**
 * Direct MCP preprocessor for `sqlite_integrity_check`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and undocumented
 * `snake_case` keys, and resolves documented aliases literally without numeric string/BigInt coercions.
 */
export function preprocessIntegrityCheckDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    INTEGRITY_DIRECT_KEYS,
    INTEGRITY_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "tableName", aliasKeys: INTEGRITY_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: INTEGRITY_DIRECT_SCH_ALIASES },
    ],
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "tableName",
      INTEGRITY_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      INTEGRITY_DIRECT_SCH_ALIASES,
    );
    deduplicateMatchingDirectMaxAliases(
      resolved,
      "maxErrors",
      INTEGRITY_DIRECT_MAX_ALIASES,
    );
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_optimize`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and undocumented
 * `snake_case` keys, and resolves documented aliases literally without boolean coercions.
 */
export function preprocessOptimizeDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    OPTIMIZE_DIRECT_KEYS,
    OPTIMIZE_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "table", aliasKeys: OPTIMIZE_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: OPTIMIZE_DIRECT_SCH_ALIASES },
    ],
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "table",
      OPTIMIZE_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      OPTIMIZE_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_index_stats`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and undocumented
 * `snake_case` keys, resolves documented aliases literally, and inverts literal boolean
 * `includeSystem*` aliases.
 */
export function preprocessIndexStatsDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    INDEX_STATS_DIRECT_KEYS,
    INDEX_STATS_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "table", aliasKeys: INDEX_STATS_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: INDEX_STATS_DIRECT_SCH_ALIASES },
    ],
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
