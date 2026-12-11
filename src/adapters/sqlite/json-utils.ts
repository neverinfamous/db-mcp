/**
 * SQLite JSON Utilities
 *
 * Provides JSON normalization and JSONB binary storage support for SQLite 3.45+.
 * Features:
 * - Deep key sorting for consistent storage
 * - Whitespace normalization (compact format)
 * - Unicode normalization (NFC)
 * - Optional type coercion
 * - JSONB format detection and conversion
 */

import type { JsonNormalizationResult, JsonValue } from "./types.js";
import { DbMcpError, ErrorCategory } from "../../utils/errors/index.js";
import { isRecord } from "../../utils/type-guards.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Options for JSON normalization
 */
export interface NormalizationOptions {
  /** Sort object keys alphabetically (deep) */
  sortKeys?: boolean;

  /** Remove unnecessary whitespace */
  compact?: boolean;

  /** Apply Unicode NFC normalization to strings */
  unicodeNormalize?: boolean;

  /** Coerce string values to numbers/booleans when possible */
  typeCoercion?: boolean;
}

/**
 * Default normalization options
 */
export const DEFAULT_NORMALIZATION_OPTIONS: Required<NormalizationOptions> = {
  sortKeys: true,
  compact: true,
  unicodeNormalize: true,
  typeCoercion: false,
};

// =============================================================================
// JSON Normalization
// =============================================================================

interface ParsedJsonWithMarkers {
  parsed: unknown;
  bigIntMarker: string | undefined;
}

const LONG_OR_FLOAT_JSON_RE = /\d{16}|[eE.]|-0\b/;
const JSON_PATH_REGEX =
  /^\$(\.[a-zA-Z_][a-zA-Z0-9_]*|\."[^"]*"|\[\d+\]|\[#[-\d]*\]|\["[^"]*"\]|\['[^']*'\])*$/;

function parseJsonStringForNormalization(
  raw: string,
  typeCoercion: boolean,
): { ok: true; data: ParsedJsonWithMarkers } | { ok: false } {
  try {
    if (typeCoercion || !LONG_OR_FLOAT_JSON_RE.test(raw)) {
      return { ok: true, data: { parsed: JSON.parse(raw), bigIntMarker: undefined } };
    }
    const marker = `__BIGINT_${Math.random().toString(36).slice(2)}_${Date.now()}_`;
    let usedMarker = false;
    const parsed: unknown = JSON.parse(
      raw,
      (_key: string, val: unknown, context?: { source?: string }) => {
        if (
          typeof val === "number" &&
          context?.source !== undefined &&
          /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(context.source) &&
          (!Number.isFinite(val) || String(val) !== context.source || !Number.isSafeInteger(val))
        ) {
          usedMarker = true;
          return `${marker}${context.source}__`;
        }
        return val;
      },
    );
    return { ok: true, data: { parsed, bigIntMarker: usedMarker ? marker : undefined } };
  } catch (err: unknown) {
    if (err instanceof RangeError) throw err;
    return { ok: false };
  }
}

/**
 * Normalize a JSON value for consistent storage
 *
 * @param value - The value to normalize (can be any JSON-compatible value)
 * @param options - Normalization options
 * @returns Normalization result with the normalized string and change details
 */
export function normalizeJson(
  value: unknown,
  options: NormalizationOptions = {},
): JsonNormalizationResult {
  const opts = { ...DEFAULT_NORMALIZATION_OPTIONS, ...options };
  const changes: string[] = [];

  let parsed: unknown;
  let bigIntMarker: string | undefined;
  if (typeof value === "string") {
    const parsedResult = parseJsonStringForNormalization(value, opts.typeCoercion);
    if (!parsedResult.ok) {
      changes.push("Input is not valid JSON");
      return { normalized: value, wasModified: false, changes };
    }
    parsed = parsedResult.data.parsed;
    bigIntMarker = parsedResult.data.bigIntMarker;
  } else {
    parsed = value;
  }

  const normalized = normalizeValue(parsed, opts, changes, "");
  let normalizedStr = opts.compact
    ? JSON.stringify(normalized)
    : JSON.stringify(normalized, null, 2);

  if (bigIntMarker !== undefined) {
    const regex = new RegExp(
      `"${bigIntMarker}(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)__"`,
      "g",
    );
    normalizedStr = normalizedStr.replace(regex, "$1");
  }

  const wasModified =
    typeof value === "string"
      ? normalizedStr !== value
      : changes.length > 0 || (!opts.compact && normalizedStr !== JSON.stringify(value));
  return {
    normalized: normalizedStr,
    wasModified,
    changes,
  };
}

function normalizeStringValue(
  value: string,
  options: Required<NormalizationOptions>,
  changes: string[],
  path: string,
): unknown {
  let result = value;
  if (options.unicodeNormalize) {
    const nfc = value.normalize("NFC");
    if (value !== nfc) {
      result = nfc;
      changes.push(`${path || "$"}: Unicode normalized`);
    }
  }
  if (!options.typeCoercion) {
    return result;
  }
  const lower = result.toLowerCase();
  if (lower === "true") {
    changes.push(`${path || "$"}: Coerced "true" to boolean`);
    return true;
  }
  if (lower === "false") {
    changes.push(`${path || "$"}: Coerced "false" to boolean`);
    return false;
  }
  const num = Number(result);
  if (Number.isFinite(num) && result.trim() !== "") {
    changes.push(`${path || "$"}: Coerced "${result}" to number`);
    return num;
  }
  return result;
}

function areKeysSorted(keys: string[]): boolean {
  for (let i = 0; i < keys.length - 1; i++) {
    const k1 = keys[i];
    const k2 = keys[i + 1];
    if (k1 !== undefined && k2 !== undefined && k1 > k2) {
      return false;
    }
  }
  return true;
}

function normalizeRecordValue(
  obj: Record<string, unknown>,
  options: Required<NormalizationOptions>,
  changes: string[],
  path: string,
): Record<string, unknown> {
  let keys = Object.keys(obj);
  if (options.sortKeys && !areKeysSorted(keys)) {
    keys = keys.sort();
    changes.push(`${path || "$"}: Keys sorted`);
  }
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const normalizedItem = normalizeValue(obj[key], options, changes, `${path || "$"}.${key}`);
    Object.defineProperty(result, key, {
      value: normalizedItem,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

/**
 * Recursively normalize a JSON value
 */
function normalizeValue(
  value: unknown,
  options: Required<NormalizationOptions>,
  changes: string[],
  path: string,
): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    return normalizeStringValue(value, options, changes, path);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      normalizeValue(item, options, changes, `${path || "$"}[${index}]`),
    );
  }
  if (isRecord(value)) {
    return normalizeRecordValue(value, options, changes, path);
  }
  return value;
}

// =============================================================================
// JSONB Support Detection
// =============================================================================

declare global {
  var __dbmcp_jsonbSupportedCache: boolean | undefined;
}

/** Cached JSONB support status */
const GLOBAL_CACHE_KEY = "__dbmcp_jsonbSupportedCache";

/**
 * Check if SQLite version supports JSONB (3.45.0+)
 *
 * @param versionString - SQLite version string (e.g., "3.45.0")
 * @returns true if JSONB is supported
 */
export function isJsonbSupportedVersion(versionString: string): boolean {
  const versionRegex = /^(\d+)\.(\d+)\.?(\d+)?/;
  const match = versionRegex.exec(versionString);
  if (!match) return false;

  const major = parseInt(match[1] ?? "0", 10);
  const minor = parseInt(match[2] ?? "0", 10);

  // JSONB was introduced in SQLite 3.45.0
  return major > 3 || (major === 3 && minor >= 45);
}

/**
 * Check if JSONB is supported (uses cached value)
 */
export function isJsonbSupported(): boolean {
  return globalThis[GLOBAL_CACHE_KEY] ?? false;
}

/**
 * Set JSONB support status (called by adapter on connect)
 */
export function setJsonbSupported(supported: boolean): void {
  globalThis[GLOBAL_CACHE_KEY] = supported;
}

// =============================================================================
// JSONB Conversion Utilities
// =============================================================================

/**
 * Wrap JSON in jsonb() for storage
 * Returns SQL fragment that converts JSON to JSONB
 *
 * @param jsonValue - JSON string value
 * @returns SQL expression for JSONB storage
 */
export function toJsonbSql(jsonValue: string): string {
  const escaped = jsonValue.replace(/'/g, "''");
  return `jsonb('${escaped}')`;
}

/**
 * Wrap JSON in json() for text storage
 *
 * @param jsonValue - JSON string value
 * @returns SQL expression for text JSON storage
 */
export function toJsonSql(jsonValue: string): string {
  const escaped = jsonValue.replace(/'/g, "''");
  return `json('${escaped}')`;
}

/**
 * Get SQL function name for JSONB-aware operations
 * Falls back to text JSON functions if JSONB not supported
 */
export function getJsonFunction(baseName: string, useJsonb: boolean): string {
  if (!useJsonb || !isJsonbSupported()) {
    return baseName; // json_extract, json_set, etc.
  }
  return baseName.replace("json_", "jsonb_"); // jsonb_extract, jsonb_set, etc.
}

/**
 * Detect storage format of a JSON value from SQLite
 *
 * @param value - Value from SQLite query result
 * @returns 'jsonb' if BLOB, 'text' if string/number/boolean/bigint, 'unknown' otherwise
 */
export function detectJsonStorageFormat(
  value: unknown,
): "jsonb" | "text" | "unknown" {
  if (value instanceof Buffer || value instanceof Uint8Array) {
    return "jsonb";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return "text";
  }
  return "unknown";
}

function isAlreadyParsedJsonValue(val: unknown): val is JsonValue {
  return Boolean(val) && typeof val === "object" && !(val instanceof Uint8Array);
}

function isParsedJsonValue(val: unknown): val is JsonValue {
  return (
    val === null ||
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "boolean" ||
    typeof val === "object"
  );
}

const LONG_INT_RE = /\d{16}/;

/**
 * Parse JSON from various storage formats
 */
export function parseJsonValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (isAlreadyParsedJsonValue(value)) return value;
  if (value instanceof Uint8Array) {
    throw new DbMcpError(
      "JSONB blob cannot be parsed directly. Use json() in SQL query.",
      "JSON_PARSE_ERROR",
      ErrorCategory.VALIDATION,
    );
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = LONG_INT_RE.test(value)
        ? JSON.parse(
            value,
            (_key: string, val: unknown, context?: { source?: string }) => {
              if (
                typeof val === "number" &&
                context?.source !== undefined &&
                /^-?\d+$/.test(context.source) &&
                !Number.isSafeInteger(val)
              ) {
                return context.source;
              }
              return val;
            },
          )
        : JSON.parse(value);
      return isParsedJsonValue(parsed) ? parsed : null;
    } catch {
      return value;
    }
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  return null;
}

// =============================================================================
// Validation Utilities
// =============================================================================

/**
 * Validate JSON path syntax
 *
 * @param path - JSON path (e.g., "$.foo.bar[0]")
 * @returns true if valid
 */
export function isValidJsonPath(path: string): boolean {
  if (!path.startsWith("$")) {
    return false;
  }

  // Basic validation: alphanumeric, dots, brackets, underscores, quoted strings, and array syntax including #
  return JSON_PATH_REGEX.test(path);
}

/**
 * Check if a string is valid JSON
 */
export function isValidJson(str: string): boolean {
  try {
    JSON.parse(str);
    return true;
  } catch {
    return false;
  }
}
