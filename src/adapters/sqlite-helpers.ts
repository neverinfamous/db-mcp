/**
 * Shared SQLite Adapter Helpers
 *
 * Common utilities shared between WASM (sql.js) and native (better-sqlite3) adapters.
 */

import type { SqliteOptions } from "./sqlite/types.js";
import {
  isJsonbSupportedVersion,
  setJsonbSupported,
} from "./sqlite/json-utils.js";
import type { ModuleLogger } from "../utils/logger/index.js";
import { ConfigurationError, ValidationError } from "../utils/errors/index.js";
import { isArrayBuffer } from "../utils/type-guards.js";

function isDate(value: unknown): value is Date {
  return (
    value instanceof Date ||
    Object.prototype.toString.call(value) === "[object Date]"
  );
}

function isByteValues(data: unknown[]): data is number[] {
  return data.every(
    (n: unknown) =>
      typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
  );
}

function decodeSerializedUint8Array(data: unknown): Uint8Array {
  if (!Array.isArray(data)) {
    throw new ValidationError(
      "Malformed buffer object in query parameters: 'data' must be an array of integers",
      "VALIDATION_ERROR",
    );
  }
  if (!isByteValues(data)) {
    throw new ValidationError(
      "Malformed buffer object in query parameters: 'data' array contains invalid integers (must be 0-255)",
      "VALIDATION_ERROR",
    );
  }
  return new Uint8Array(data);
}

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

function stringifyParamObject(p: object): string {
  try {
    return JSON.stringify(
      p,
      function (this: unknown, key: string, val: unknown) {
        const orig: unknown =
          typeof this === "object" && this !== null
            ? Reflect.get(this, key)
            : val;
        if (typeof orig === "number" && !Number.isFinite(orig)) {
          throw new ValidationError(
            `Invalid numeric value (${String(orig)}) in query parameters: must be a finite number`,
            "VALIDATION_ERROR",
          );
        }
        if (isDate(orig) && Number.isNaN(orig.getTime())) {
          throw new ValidationError(
            "Invalid Date value in query parameters",
            "VALIDATION_ERROR",
          );
        }
        return val;
      },
    );
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ValidationError(
      `Invalid object value in query parameters: ${msg}`,
      "VALIDATION_ERROR",
    );
  }
}

function normalizeObjectParamValue(p: object): unknown {
  if (Buffer.isBuffer(p)) {
    return new Uint8Array(p);
  }
  if (isArrayBuffer(p)) {
    return new Uint8Array(p);
  }
  if (ArrayBuffer.isView(p)) {
    return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
  }
  if (
    "buffer" in p &&
    "byteLength" in p &&
    "byteOffset" in p &&
    isArrayBuffer(p.buffer) &&
    typeof p.byteOffset === "number" &&
    typeof p.byteLength === "number"
  ) {
    return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
  }
  if ("type" in p && p.type === "Buffer" && "data" in p) {
    return decodeSerializedUint8Array(p.data);
  }
  return stringifyParamObject(p);
}

function normalizeSingleParamValue(p: unknown): unknown {
  if (p === null || p === undefined) return null;
  if (typeof p === "boolean") return p ? 1 : 0;
  if (typeof p === "number") {
    if (!Number.isFinite(p)) {
      throw new ValidationError(
        "Invalid numeric value in query parameters: must be a finite number",
        "VALIDATION_ERROR",
      );
    }
    return Object.is(p, -0) ? 0 : p;
  }
  if (typeof p === "bigint") {
    if (p < MIN_SQLITE_INT64 || p > MAX_SQLITE_INT64) {
      throw new ValidationError(
        `BigInt value (${p.toString()}) exceeds SQLite 64-bit signed integer range`,
        "VALIDATION_ERROR",
      );
    }
    return p;
  }
  if (isDate(p)) {
    const time = p.getTime();
    if (Number.isNaN(time)) {
      throw new ValidationError(
        "Invalid Date value in query parameters",
        "VALIDATION_ERROR",
      );
    }
    return p.toISOString();
  }
  if (typeof p === "object" && !(p instanceof Uint8Array)) {
    return normalizeObjectParamValue(p);
  }
  return p;
}

/**
 * Safely strip single-line and multi-line comments from SQL without removing them from within string literals.
 */
export function stripSqlComments(sql: string): string {
  let result = "";
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const nextC = sql[i + 1] || "";

    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
        result += c;
      }
      continue;
    }

    if (inBlockComment) {
      if (c === "*" && nextC === "/") {
        inBlockComment = false;
        result += " ";
        i++; // skip "/"
      }
      continue;
    }

    if (inString) {
      result += c;
      if (c === stringChar) {
        // Next char might be the same (escaped quote) but we don't care about state machine context
        // because the loop handles it perfectly well (if next is also quote, next iteration will toggle inString back to true)
        inString = false;
      }
      continue;
    }

    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inString = true;
      stringChar = c === "[" ? "]" : c;
      result += c;
      continue;
    }

    if (c === "-" && nextC === "-") {
      inLineComment = true;
      i++; // skip second "-"
      continue;
    }

    if (c === "/" && nextC === "*") {
      inBlockComment = true;
      i++; // skip "*"
      continue;
    }

    result += c;
  }

  return result;
}

/**
 * Check if SQL is a DDL statement (CREATE, ALTER, DROP).
 * Used to auto-invalidate schema cache on structure changes.
 */
export function isDDL(sql: string): boolean {
  const normalized = stripSqlComments(sql)
    .replace(/^[;\s]+/, "")
    .trim()
    .toUpperCase();
  return (
    normalized.startsWith("CREATE") ||
    normalized.startsWith("ALTER") ||
    normalized.startsWith("DROP") ||
    normalized.startsWith("ATTACH") ||
    normalized.startsWith("DETACH")
  );
}

/**
 * Define an own enumerable property on a plain record without triggering
 * `Object.prototype.__proto__` when `key === "__proto__"`.
 */
export function setSafeOwnProp<T = unknown>(
  obj: Record<string, T>,
  key: string,
  value: T,
): void {
  if (key === "__proto__") {
    Object.defineProperty(obj, "__proto__", {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    obj[key] = value;
  }
}

/**
 * Normalize parameters for SQLite binding.
 * Converts booleans to integers since SQLite doesn't have native boolean type.
 * Shared between WASM and native adapters.
 */
export function normalizeSqliteParams(
  params?: unknown[] | Record<string, unknown>,
): unknown[] | Record<string, unknown> | undefined {
  if (!params) return undefined;

  if (Array.isArray(params)) {
    return params.map((p) => normalizeSingleParamValue(p));
  }

  // Handle Record<string, unknown>
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    const p = normalizeSingleParamValue(value);

    // Normalize parameter names for cross-adapter compatibility.
    // better-sqlite3 expects keys without prefixes (e.g. "name"),
    // while sql.js expects keys with exact prefixes (e.g. "$name").
    // We populate all variants to ensure compatibility across backends.
    const baseName = key.replace(/^[$:@]/, "");
    setSafeOwnProp(result, baseName, p);
    result[`$${baseName}`] = p;
    result[`:${baseName}`] = p;
    result[`@${baseName}`] = p;
  }
  return result;
}

// =============================================================================
// Shared PRAGMA Helpers
// =============================================================================

/**
 * Abstraction over the different PRAGMA execution APIs.
 * - WASM (sql.js): `db.run("PRAGMA journal_mode = WAL")`
 * - Native (better-sqlite3): `db.pragma("journal_mode = WAL")`
 */
export interface PragmaExecutor {
  /** Execute a PRAGMA statement (e.g., "journal_mode = WAL") */
  runPragma(pragma: string): void;
}

/**
 * Apply common SQLite PRAGMA options.
 * Shared between WASM and native adapters to eliminate duplication.
 */
export function applyCommonPragmas(
  executor: PragmaExecutor,
  options: SqliteOptions,
): void {
  if (options.walMode) {
    executor.runPragma("journal_mode = WAL");
  }
  if (options.foreignKeys !== undefined) {
    executor.runPragma(`foreign_keys = ${options.foreignKeys ? "ON" : "OFF"}`);
  }
  if (options.busyTimeout !== undefined) {
    if (!Number.isSafeInteger(options.busyTimeout) || options.busyTimeout < 0) {
      throw new ConfigurationError(
        `Invalid SQLite busyTimeout: ${String(options.busyTimeout)}`,
      );
    }
    executor.runPragma(`busy_timeout = ${String(options.busyTimeout)}`);
  }
  if (options.cacheSize !== undefined) {
    if (!Number.isSafeInteger(options.cacheSize)) {
      throw new ConfigurationError(
        `Invalid SQLite cacheSize: ${String(options.cacheSize)}`,
      );
    }
    executor.runPragma(`cache_size = ${String(options.cacheSize)}`);
  }
}

// =============================================================================
// Shared WAL & JSONB Helpers
// =============================================================================

/**
 * Auto-enable WAL mode for file-based databases if not already configured.
 * Shared between WASM and native adapters.
 *
 * @param executor - PragmaExecutor for the adapter's API
 * @param filePath - Database file path (skips if ":memory:")
 * @param options - SqliteOptions (skips if walMode already set)
 * @param log - Module logger for info/debug output
 */
export function autoEnableWal(
  executor: PragmaExecutor,
  filePath: string,
  options: SqliteOptions | undefined,
  log: ModuleLogger,
): void {
  if (filePath === ":memory:" || options?.walMode) return;
  try {
    executor.runPragma("journal_mode = WAL");
    log.info("Enabled WAL mode for better concurrency", {
      code: "SQLITE_WAL",
    });
  } catch {
    // WAL mode may not be supported (e.g., sql.js limitations)
  }
}

/**
 * Detect JSONB support and update the global flag.
 * Shared between WASM and native adapters.
 *
 * @param getVersion - Callback that returns the SQLite version string
 * @param log - Module logger for info output
 */
export function detectAndSetJsonbSupport(
  getVersion: () => string,
  log: ModuleLogger,
): void {
  try {
    const version = getVersion();
    const jsonbSupported = isJsonbSupportedVersion(version);
    setJsonbSupported(jsonbSupported);
    if (jsonbSupported) {
      log.info(`JSONB support enabled (SQLite ${version})`, {
        code: "SQLITE_JSONB",
      });
    }
  } catch {
    setJsonbSupported(false);
  }
}
