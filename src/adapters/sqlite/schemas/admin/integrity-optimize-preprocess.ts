/**
 * Dual-Schema Input Preprocessing & Normalization for Integrity Check and Optimize Tools
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions while handler validation schemas
 * preserve full flexibility and reject non-plain objects cleanly.
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_ALIAS_MAP,
  ADMIN_TBL_KEYS,
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "./pragma-preprocess.js";

const INTEGRITY_TBL_KEYS = [
  "tableName",
  "table",
  "table_name",
  "tbl",
  "target",
  "name",
] as const;

const INTEGRITY_SCH_KEYS = ["schema", "database", "db", "alias"] as const;

const INTEGRITY_MAX_KEYS = [
  "maxErrors",
  "limit",
  "max",
  "max_errors",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
] as const;

const INDEX_STATS_TBL_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
] as const;

const INDEX_STATS_SCH_KEYS = ["schema", "database", "db", "alias"] as const;

const INDEX_STATS_EXCLUDE_KEYS = [
  "excludeSystemIndexes",
  "excludeSystem",
  "exclude_system",
  "exclude_system_indexes",
] as const;

const INDEX_STATS_INCLUDE_KEYS = [
  "includeSystemIndexes",
  "include_system_indexes",
  "includeSystem",
  "include_system",
] as const;

const INDEX_STATS_OPTIONAL_KEYS = [
  ...INDEX_STATS_TBL_KEYS,
  ...INDEX_STATS_SCH_KEYS,
  ...INDEX_STATS_EXCLUDE_KEYS,
  ...INDEX_STATS_INCLUDE_KEYS,
] as const;

const INDEX_STATS_ALIAS_MAP = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  excludeSystem: "excludeSystemIndexes",
  exclude_system: "excludeSystemIndexes",
  exclude_system_indexes: "excludeSystemIndexes",
} as const;

const INTEGRITY_ALIAS_MAP = {
  table: "tableName",
  table_name: "tableName",
  tbl: "tableName",
  target: "tableName",
  name: "tableName",
  database: "schema",
  db: "schema",
  alias: "schema",
  limit: "maxErrors",
  max: "maxErrors",
  max_errors: "maxErrors",
  maxResults: "maxErrors",
  max_results: "maxErrors",
  maxRows: "maxErrors",
  max_rows: "maxErrors",
} as const;

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

/** Coerce scalar containers, safe bigints, and decimal integer strings for `maxErrors`; keep blank strings invalid. */
export const coerceIntegrityMaxErrors = (rawVal: unknown): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (val === null) {
    return undefined;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    (typeof val === "object" && val !== null)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") {
      return rawVal;
    }
    const trimmed = stripBalancedOuterQuotes(rawTrimmed);
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Coerce scalar containers, boolean keywords, and `0`/`1` values for `sqlite_optimize`; keep blank strings invalid. */
export const coerceOptimizeBoolean = (rawVal: unknown): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (val === null) {
    return undefined;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    (typeof val === "object" && val !== null)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (typeof val === "string") {
    const lower = stripBalancedOuterQuotes(val.trim()).toLowerCase();
    if (lower === "") {
      return rawVal;
    }
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") {
      return false;
    }
    return rawVal;
  }
  if (typeof val === "number") {
    return val === 1 ? true : val === 0 ? false : val;
  }
  if (typeof val === "bigint") {
    return val === 1n ? true : val === 0n ? false : val;
  }
  return val;
};

/** Registration integer schema preserving JSON Schema bounds/descriptions while accepting `null` and coerced strings. */
export const OptionalIntegrityMaxErrors = buildValidatedPreprocessSchema(
  coerceIntegrityMaxErrors,
  INVALID_ADMIN_INPUT,
  z.number().int().min(1).max(2147483647).optional(),
  "Invalid maxErrors: expected a positive 32-bit integer",
).optional();

/** Registration boolean schema preserving JSON Schema type/descriptions while accepting `null` and coerced scalars. */
export const OptionalOptimizeBoolean = buildValidatedPreprocessSchema(
  coerceOptimizeBoolean,
  INVALID_ADMIN_INPUT,
  z.boolean().optional(),
  "Invalid boolean value: expected a boolean",
).optional();

/** Reject non-plain objects, symbols, forbidden own keys, dirty containers/cycles, and `__proto__`; map `undefined` to `{}`. */
export const preparePlainAdminObject = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true, true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

// [INTENT] Omit null/undefined optional keys rather than storing `undefined` so
// `resolveAliasesMoved` can still promote populated fallback aliases.
/** Omit `null`/`undefined` optional keys while rejecting own `__proto__`. */
export const omitNullAndUndefinedKeys = (
  obj: Record<string, unknown>,
  optionalKeys: readonly string[],
): Record<string, unknown> | symbol => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    if (optionalKeys.includes(k) && (v === null || v === undefined)) {
      continue;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

const pruneBlankMaxErrorsAliases = (obj: Record<string, unknown>): void => {
  const hasValidMax = INTEGRITY_MAX_KEYS.some((k) => {
    const v = obj[k];
    if (v === undefined || v === null) {
      return false;
    }
    if (typeof v === "string" && v.trim() === "") {
      return false;
    }
    return typeof coerceIntegrityMaxErrors(v) === "number";
  });
  if (!hasValidMax) {
    return;
  }
  for (const k of INTEGRITY_MAX_KEYS) {
    const v = obj[k];
    if (typeof v === "string" && v.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
};

export const INTEGRITY_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "tableName",
    aliasKeys: ["table", "table_name", "tbl", "target", "name"],
    label: "tableName",
  },
  {
    canonicalKey: "schema",
    aliasKeys: ["database", "db", "alias"],
    label: "schema",
  },
  {
    canonicalKey: "maxErrors",
    aliasKeys: [
      "limit",
      "max",
      "max_errors",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
    ],
    label: "maxErrors",
  },
];

export const OPTIMIZE_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "table",
    aliasKeys: [
      "tableName",
      "table_name",
      "tbl",
      "target",
      "index",
      "indexName",
      "index_name",
      "name",
    ],
    label: "table",
  },
  {
    canonicalKey: "schema",
    aliasKeys: ["database", "db", "alias"],
    label: "schema",
  },
];

const deduplicateMatchingCodeModeMaxAliases = (
  obj: Record<string, unknown>,
  canonicalKey: string,
  keys: readonly string[],
): void => {
  const canonCoerced = coerceIntegrityMaxErrors(obj[canonicalKey]);
  if (typeof canonCoerced !== "number") {
    return;
  }
  for (const k of keys) {
    if (k === canonicalKey || !(k in obj)) {
      continue;
    }
    const aliasCoerced = coerceIntegrityMaxErrors(obj[k]);
    if (
      typeof aliasCoerced === "number" &&
      Object.is(aliasCoerced, canonCoerced)
    ) {
      Reflect.deleteProperty(obj, k);
    }
  }
};

/** Preprocess handler input for `sqlite_integrity_check`: reject non-plain objects/symbols/proto and resolve aliases. */
export const preprocessIntegrityCheckInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = preparePlainAdminObject(rawVal);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const cleaned = omitNullAndUndefinedKeys(safeObj, [
    ...INTEGRITY_TBL_KEYS,
    ...INTEGRITY_SCH_KEYS,
    ...INTEGRITY_MAX_KEYS,
  ]);
  if (!isRecord(cleaned)) {
    return cleaned;
  }
  pruneBlankMaxErrorsAliases(cleaned);
  const pre = stripBlankAliasGroups(cleaned, [
    INTEGRITY_TBL_KEYS,
    INTEGRITY_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, INTEGRITY_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "tableName",
      INTEGRITY_TBL_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      INTEGRITY_SCH_KEYS,
    );
    deduplicateMatchingCodeModeMaxAliases(
      resolved,
      "maxErrors",
      INTEGRITY_MAX_KEYS,
    );
  }
  return resolved;
};

/** Preprocess handler input for `sqlite_optimize`: reject non-plain objects/symbols/proto and resolve aliases. */
export const preprocessOptimizeInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = preparePlainAdminObject(rawVal);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const cleaned = omitNullAndUndefinedKeys(safeObj, [
    ...ADMIN_TBL_KEYS,
    ...ADMIN_SCH_KEYS,
    "reindex",
    "analyze",
  ]);
  if (!isRecord(cleaned)) {
    return cleaned;
  }
  const pre = stripBlankAliasGroups(cleaned, [ADMIN_TBL_KEYS, ADMIN_SCH_KEYS]);
  const resolved = moveCodeModeAliases(pre, ADMIN_TBL_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "table",
      ADMIN_TBL_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      ADMIN_SCH_KEYS,
    );
  }
  return resolved;
};

/** Preprocess handler input for `sqlite_index_stats`: reject non-plain objects/symbols/proto and resolve aliases. */
export const preprocessIndexStatsInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = preparePlainAdminObject(rawVal);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const cleaned = omitNullAndUndefinedKeys(safeObj, INDEX_STATS_OPTIONAL_KEYS);
  if (!isRecord(cleaned)) {
    return cleaned;
  }
  const pre = stripBlankAliasGroups(cleaned, [
    INDEX_STATS_TBL_KEYS,
    INDEX_STATS_SCH_KEYS,
  ]);
  const resolved = stripBlankAliasGroups(
    resolveAliasesMoved(pre, INDEX_STATS_ALIAS_MAP),
    [],
    ["table_name", "exclude_system", "exclude_system_indexes"],
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  if (resolved["excludeSystemIndexes"] === undefined) {
    const inc =
      resolved["includeSystemIndexes"] ??
      resolved["include_system_indexes"] ??
      resolved["includeSystem"] ??
      resolved["include_system"];
    if (inc !== undefined) {
      const coerced = coerceOptimizeBoolean(inc);
      resolved["excludeSystemIndexes"] =
        typeof coerced === "boolean" ? !coerced : inc;
    }
  }
  for (const key of INDEX_STATS_INCLUDE_KEYS) {
    Reflect.deleteProperty(resolved, key);
  }
  return resolved;
};

/** Preprocess handler input for `sqlite_pragma_database_list`: accept `undefined` as `{}` and reject non-plain objects. */
export const preprocessPragmaDatabaseListInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return preparePlainAdminObject(rawVal);
};
