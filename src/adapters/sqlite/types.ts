/**
 * SQLite Adapter Types
 *
 * Type definitions specific to the SQLite adapter including
 * configuration, query results, and tool input schemas.
 */

import type { DatabaseConfig, QueryResult } from "../../types/index.js";
import { isMap, isSet } from "node:util/types";
import { setSafeOwnProp } from "../sqlite-helpers.js";

// =============================================================================
// Configuration Types
// =============================================================================

/**
 * SQLite-specific options (with index signature for compatibility)
 */
export interface SqliteOptions {
  /** Enable WAL mode for better concurrency */
  walMode?: boolean;

  /** Foreign key enforcement */
  foreignKeys?: boolean;

  /** Busy timeout in milliseconds */
  busyTimeout?: number;

  /** Cache size in pages (negative = KB) */
  cacheSize?: number;

  /** Enable SpatiaLite extension if available */
  spatialite?: boolean;

  /** Enable CSV extension for CSV virtual tables */
  csv?: boolean;

  /**
   * JSON storage format:
   * - 'text': Always use text JSON (compatible with all SQLite versions)
   * - 'jsonb': Use JSONB binary format (requires SQLite 3.45+, falls back to text)
   * - 'auto': Use JSONB if available, else text (default)
   */
  jsonStorage?: "text" | "jsonb" | "auto";

  /** Enable automatic JSON normalization (key sorting, compact format) */
  jsonNormalize?: boolean;

  /** SQLCipher encryption key (Native only) */
  encryptionKey?: string;

  /** Index signature for compatibility with DatabaseConfig.options */
  [key: string]: unknown;
}

/**
 * SQLite-specific configuration extending base DatabaseConfig
 */
export interface SqliteConfig extends DatabaseConfig {
  type: "sqlite";

  /** Path to SQLite database file (use ':memory:' for in-memory) */
  filePath?: string;

  /** Optional SQL statements to run immediately after connection */
  initializationSql?: string[];

  /** SQLCipher encryption key (Native only) */
  encryptionKey?: string;

  /** SQLite-specific options */
  options?: SqliteOptions;
}

/**
 * SQLite query result with additional metadata
 */
export interface SqliteQueryResult extends QueryResult {
  /** Changes made by the query */
  changes?: number;

  /** Last row ID for INSERT operations */
  lastInsertRowid?: number | bigint;
}

// =============================================================================
// JSON Types
// =============================================================================

/**
 * Supported JSON value types
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * JSON normalization result
 */
export interface JsonNormalizationResult {
  normalized: string;
  wasModified: boolean;
  changes: string[];
}

// =============================================================================
// Tool Input Schemas (Zod)
// =============================================================================

/**
 * Alias coercion: maps legacy parameter names to canonical names.
 * If the canonical field is missing but the alias is present, the alias
 * value is transparently moved to the canonical field.
 *
 * Applied in handlers before `.parse()` — NOT in the schema itself,
 * because wrapping in `z.preprocess()` turns `ZodObject` into `ZodEffects`
 * which breaks the SDK's `.partial()` call in `registerToolImpl`.
 */

/**
 * Coerce string-typed numbers to actual numbers.
 * Returns undefined for non-numeric strings so the schema default kicks in.
 */

function isMapLike(value: unknown): value is Map<unknown, unknown> {
  return value instanceof Map || isMap(value);
}

const FORBIDDEN_ALIAS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function copyAliasRecord(params: object): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  if (isMapLike(params)) {
    for (const [key, value] of params.entries()) {
      setSafeOwnProp(obj, String(key), value);
    }
    return obj;
  }
  for (const key in params) {
    if (!Object.hasOwn(params, key)) continue;
    setSafeOwnProp(obj, key, Reflect.get(params, key));
  }
  return obj;
}

function shouldOverrideAlias(
  obj: Record<string, unknown>,
  alias: string,
  canonical: string,
): boolean {
  if (FORBIDDEN_ALIAS_KEYS.has(alias) || FORBIDDEN_ALIAS_KEYS.has(canonical)) {
    return false;
  }
  const aliasVal = Object.hasOwn(obj, alias) ? obj[alias] : undefined;
  if (aliasVal === undefined) return false;
  const canonicalVal = Object.hasOwn(obj, canonical) ? obj[canonical] : undefined;
  if (canonicalVal === undefined) return true;
  if (aliasVal === null) return false;
  if (canonicalVal === null) return true;
  if (
    typeof canonicalVal === "string" &&
    canonical !== "filepath" &&
    canonicalVal
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim() === ""
  ) {
    return true;
  }
  if (Array.isArray(canonicalVal) && canonicalVal.length === 0) {
    return true;
  }
  return (
    typeof canonicalVal === "object" &&
    !Array.isArray(canonicalVal) &&
    Object.prototype.toString.call(canonicalVal) === "[object Object]" &&
    Object.keys(canonicalVal).length === 0
  );
}

function applyExplicitAliases(
  obj: Record<string, unknown>,
  aliasMap: Record<string, string>,
  moveAliases: boolean,
): void {
  let hasAnyAlias = false;
  for (const key in obj) {
    if (Object.hasOwn(obj, key) && Object.hasOwn(aliasMap, key)) {
      hasAnyAlias = true;
      break;
    }
  }
  if (!hasAnyAlias) return;

  const presentPairs: [string, string][] = [];
  for (const alias in aliasMap) {
    if (!Object.hasOwn(aliasMap, alias)) continue;
    const canonical = aliasMap[alias];
    if (canonical === undefined) continue;
    if (shouldOverrideAlias(obj, alias, canonical)) {
      obj[canonical] = obj[alias];
    }
    if (
      moveAliases &&
      alias !== canonical &&
      !FORBIDDEN_ALIAS_KEYS.has(alias) &&
      !FORBIDDEN_ALIAS_KEYS.has(canonical) &&
      Object.hasOwn(obj, alias) &&
      obj[alias] !== undefined
    ) {
      presentPairs.push([alias, canonical]);
    }
  }
  for (const [alias, canonical] of presentPairs) {
    const canonicalVal = Object.hasOwn(obj, canonical)
      ? obj[canonical]
      : undefined;
    if (
      Object.is(obj[alias], canonicalVal) ||
      (obj[alias] === null &&
        canonicalVal !== undefined &&
        canonicalVal !== null)
    ) {
      Reflect.deleteProperty(obj, alias);
    }
  }
}

function normalizeSnakeCaseKeys(obj: Record<string, unknown>): void {
  for (const key in obj) {
    if (!Object.hasOwn(obj, key) || !key.includes("_")) continue;
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_ALIAS_KEYS.has(camelKey)) continue;
    const existingCamel = Object.hasOwn(obj, camelKey) ? obj[camelKey] : undefined;
    if (
      (existingCamel === undefined ||
        (existingCamel === null && obj[key] !== null)) &&
      obj[key] !== undefined
    ) {
      obj[camelKey] = obj[key];
    }
  }
}

function resolveAliasesInternal(
  params: unknown,
  aliasMap: Record<string, string>,
  moveAliases: boolean,
): unknown {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return params;
  }
  if (
    params instanceof Set ||
    isSet(params) ||
    ArrayBuffer.isView(params) ||
    params instanceof ArrayBuffer
  ) {
    return params;
  }

  const obj = copyAliasRecord(params);
  normalizeSnakeCaseKeys(obj);
  applyExplicitAliases(obj, aliasMap, moveAliases);
  return obj;
}

export function resolveAliases(
  params: unknown,
  aliasMap: Record<string, string> = {},
): unknown {
  return resolveAliasesInternal(params, aliasMap, false);
}

/**
 * Like {@link resolveAliases}, but *moves* (rather than copies) each alias
 * onto its canonical key in a single object pass without a second clone.
 */
export function resolveAliasesMoved(
  params: unknown,
  aliasMap: Record<string, string> = {},
): unknown {
  return resolveAliasesInternal(params, aliasMap, true);
}

// Core Tool Schemas

// JSON Helper Schemas

// JSON Operation Schemas

// Vacuum Schema (Removed duplicate)

// Analyze JSON Schema

// Create JSON Collection

// JSON Security Scan

// Export schema types
