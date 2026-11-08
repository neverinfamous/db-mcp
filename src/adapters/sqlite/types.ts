/**
 * SQLite Adapter Types
 *
 * Type definitions specific to the SQLite adapter including
 * configuration, query results, and tool input schemas.
 */

import type { DatabaseConfig, QueryResult } from "../../types/index.js";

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

export function resolveAliases(
  params: unknown,
  aliasMap: Record<string, string> = {},
): unknown {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return params;
  if (
    params instanceof Set ||
    Object.prototype.toString.call(params) === "[object Set]" ||
    ArrayBuffer.isView(params) ||
    params instanceof ArrayBuffer
  ) {
    return params;
  }

  // Create a shallow copy to avoid mutating the original input object
  const obj: Record<string, unknown> = {};
  if (
    params instanceof Map ||
    Object.prototype.toString.call(params) === "[object Map]"
  ) {
    for (const [key, value] of (params as Map<unknown, unknown>).entries()) {
      obj[String(key)] = value;
    }
  } else {
    for (const [key, value] of Object.entries(params)) {
      obj[key] = value;
    }
  }

  // 1. Universal explicit alias: snake_case to camelCase
  for (const key of Object.keys(obj)) {
    if (key.includes("_")) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (
        (obj[camelKey] === undefined ||
          (obj[camelKey] === null && obj[key] !== null)) &&
        obj[key] !== undefined
      ) {
        obj[camelKey] = obj[key];
      }
    }
  }

  // 2. Explicit aliasMap (legacy support)
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (
      (obj[canonical] === undefined ||
        (obj[canonical] === null && obj[alias] !== null) ||
        (typeof obj[canonical] === "string" &&
          obj[canonical]
            .trim()
            .replace(/^([`"'])(.*)\1$/, "$2")
            .trim() === "" &&
          obj[alias] !== null &&
          canonical !== "filepath") ||
        (Array.isArray(obj[canonical]) &&
          obj[canonical].length === 0 &&
          obj[alias] !== null) ||
        (typeof obj[canonical] === "object" &&
          obj[canonical] !== null &&
          !Array.isArray(obj[canonical]) &&
          Object.prototype.toString.call(obj[canonical]) ===
            "[object Object]" &&
          Object.keys(obj[canonical]).length === 0 &&
          obj[alias] !== null)) &&
      obj[alias] !== undefined
    ) {
      obj[canonical] = obj[alias];
    }
  }
  return obj;
}

/**
 * Like {@link resolveAliases}, but *moves* (rather than copies) each alias
 * onto its canonical key: once the canonical field holds the alias value,
 * the alias key is removed. This prevents Zod from reporting the same
 * invalid value twice (e.g. `viewName: …; view: …` for `{ view: 42 }`).
 *
 * Alias keys whose value differs from the canonical field are kept so that
 * explicitly conflicting/invalid alias input still surfaces in validation.
 */
export function resolveAliasesMoved(
  params: unknown,
  aliasMap: Record<string, string> = {},
): unknown {
  const resolved = resolveAliases(params, aliasMap);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return resolved;
  }
  const obj: Record<string, unknown> = { ...resolved };
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (
      alias !== canonical &&
      alias in obj &&
      obj[alias] !== undefined &&
      (Object.is(obj[alias], obj[canonical]) ||
        (obj[alias] === null &&
          obj[canonical] !== undefined &&
          obj[canonical] !== null))
    ) {
      Reflect.deleteProperty(obj, alias);
    }
  }
  return obj;
}

// Core Tool Schemas

// JSON Helper Schemas

// JSON Operation Schemas

// Vacuum Schema (Removed duplicate)

// Analyze JSON Schema

// Create JSON Collection

// JSON Security Scan

// Export schema types
