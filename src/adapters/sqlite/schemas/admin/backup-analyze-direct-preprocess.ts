/**
 * Direct MCP Input Preprocessing & Field Schemas for Backup and Analyze Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, or snake_case coercions, while
 * preserving documented optional `null` -> `undefined` semantics and
 * documented registration aliases.
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "./admin-input-guards.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
} from "./backup-analyze-preprocess.js";

const BACKUP_DIRECT_ALIAS_MAP: Record<string, string> = {
  backupPath: "targetPath",
  outputPath: "targetPath",
  filePath: "targetPath",
  filepath: "targetPath",
  path: "targetPath",
  file: "targetPath",
  destination: "targetPath",
  dest: "targetPath",
};

const BACKUP_DIRECT_ALIAS_KEYS = Object.keys(BACKUP_DIRECT_ALIAS_MAP);
const BACKUP_DIRECT_KEYS = ["targetPath", ...BACKUP_DIRECT_ALIAS_KEYS] as const;

const ANALYZE_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  index: "table",
  indexName: "table",
  name: "table",
};

const ANALYZE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const ANALYZE_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...ANALYZE_DIRECT_TBL_ALIAS_MAP,
  ...ANALYZE_DIRECT_SCH_ALIAS_MAP,
};

const ANALYZE_DIRECT_TBL_ALIASES = Object.keys(ANALYZE_DIRECT_TBL_ALIAS_MAP);
const ANALYZE_DIRECT_SCH_ALIASES = Object.keys(ANALYZE_DIRECT_SCH_ALIAS_MAP);
const ANALYZE_DIRECT_KEYS = [
  "table",
  ...ANALYZE_DIRECT_TBL_ALIASES,
  "schema",
  ...ANALYZE_DIRECT_SCH_ALIASES,
] as const;

/** Direct MCP path field for `sqlite_backup` (literal string, no container/quote unwrapping). */
export const backupDirectPathField = z
  .string()
  .trim()
  .min(1, "Target path cannot be empty")
  .max(1024, "Path exceeds maximum allowed length of 1024 characters");

/** Direct MCP table/index field for `sqlite_analyze` (literal string, no container unwrapping). */
export const analyzeDirectTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

/** Direct MCP schema field for `sqlite_analyze` (literal string, no container unwrapping). */
export const analyzeDirectSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

export function omitNullishDocumentedKeys(
  obj: Record<string, unknown>,
  documentedKeys: readonly string[],
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (documentedKeys.includes(k) && (v === null || v === undefined)) {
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
}

export function stripBlankAliasesWhenCanonicalPopulated(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canon = obj[canonicalKey];
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  for (const k of aliasKeys) {
    const val = obj[k];
    if (typeof val === "string" && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
}

export function resolveDocumentedAliasesMoved(
  obj: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in copy) || copy[alias] === undefined) {
      continue;
    }
    if (copy[canonical] === undefined) {
      Object.defineProperty(copy, canonical, {
        value: copy[alias],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Reflect.deleteProperty(copy, alias);
    } else if (Object.is(copy[alias], copy[canonical])) {
      Reflect.deleteProperty(copy, alias);
    }
  }
  return copy;
}

/**
 * Direct MCP preprocessor for `sqlite_backup`:
 * Accepts clean plain objects only, rejects containers/non-plain objects/Symbols/`__proto__`
 * and undocumented `snake_case` keys, and resolves documented aliases literally.
 */
export function preprocessBackupDirectInput(rawVal: unknown): unknown {
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    typeof rawVal === "bigint"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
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
  const cleaned = omitNullishDocumentedKeys(safeObj, BACKUP_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "targetPath",
    BACKUP_DIRECT_ALIAS_KEYS,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    BACKUP_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "targetPath",
    BACKUP_DIRECT_ALIAS_KEYS,
  );
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_analyze`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys, and
 * resolves documented aliases literally.
 */
export function preprocessAnalyzeDirectInput(rawVal: unknown): unknown {
  if (rawVal === undefined) {
    return {};
  }
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    typeof rawVal === "bigint"
  ) {
    return INVALID_ADMIN_INPUT;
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
  const cleaned = omitNullishDocumentedKeys(safeObj, ANALYZE_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "table",
    ANALYZE_DIRECT_TBL_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "schema",
    ANALYZE_DIRECT_SCH_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    ANALYZE_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "table",
    ANALYZE_DIRECT_TBL_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "schema",
    ANALYZE_DIRECT_SCH_ALIASES,
  );
  return resolved;
}

/**
 * Shared Direct MCP plain-object preprocessor for schema/alias-mapped tools:
 * accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain prototypes, Symbols, own `__proto__`, and undocumented keys,
 * strips nullish fields, prunes blank aliases when canonical is populated, and
 * resolves documented aliases literally.
 */
export function preprocessDirectPlainAliasRecord(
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
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
  for (const { canonicalKey, aliasKeys } of canonicalAliasGroups) {
    stripBlankAliasesWhenCanonicalPopulated(resolved, canonicalKey, aliasKeys);
  }
  return resolved;
}
