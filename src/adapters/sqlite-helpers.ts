/**
 * Shared SQLite Adapter Helpers
 *
 * Common utilities shared between WASM (sql.js) and native (better-sqlite3) adapters.
 */

import { isDate as isNodeDate } from "node:util/types";
import type { SqliteOptions } from "./sqlite/types.js";
import {
  isJsonbSupportedVersion,
  setJsonbSupported,
} from "./sqlite/json-utils.js";
import type { ModuleLogger } from "../utils/logger/index.js";
import { ConfigurationError, ValidationError } from "../utils/errors/index.js";
import { isArrayBuffer } from "../utils/type-guards.js";
import { stripSqlComments } from "../utils/sql-comments.js";

export { stripSqlComments };

/**
 * [INTENT] Execute an unbounded chunked async step iteratively without
 * `await` inside a loop (ESLint `no-await-in-loop`) and without pinning
 * O(N) recursive async closure frames.
 */
export function runAsyncChunkLoop(step: () => Promise<boolean>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const next = (): void => {
      step().then((shouldContinue) => {
        if (shouldContinue) {
          next();
        } else {
          resolve();
        }
      }, reject);
    };
    next();
  });
}

function isDate(value: unknown): value is Date {
  return value instanceof Date || isNodeDate(value);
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
    return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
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

export function normalizeSingleParamValue(p: unknown): unknown {
  if (p === null || p === undefined) return null;
  if (typeof p === "string") return p;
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
 * Check if SQL is a DDL statement (CREATE, ALTER, DROP).
 * Used to auto-invalidate schema cache on structure changes.
 */
export function isDDL(sql: string): boolean {
  const sample = sql.length > 512 && !sql.includes("/*") && !sql.includes("--")
    ? sql.slice(0, 64)
    : sql;
  const cleaned =
    sample.includes("/*") || sample.includes("--")
      ? stripSqlComments(sql)
      : sample;
  let start = 0;
  while (start < cleaned.length) {
    const ch = cleaned[start];
    if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r" && ch !== ";") {
      break;
    }
    start++;
  }
  const head = cleaned.slice(start, start + 8).toUpperCase();
  return (
    head.startsWith("CREATE") ||
    head.startsWith("ALTER") ||
    head.startsWith("DROP") ||
    head.startsWith("ATTACH") ||
    head.startsWith("DETACH")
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
  for (const key in params) {
    if (!Object.hasOwn(params, key)) continue;
    const p = normalizeSingleParamValue(params[key]);

    // Normalize parameter names for cross-adapter compatibility.
    // better-sqlite3 expects keys without prefixes (e.g. "name"),
    // while sql.js expects keys with exact prefixes (e.g. "$name").
    // We populate all variants to ensure compatibility across backends.
    const c0 = key.charCodeAt(0);
    const baseName = c0 === 36 || c0 === 58 || c0 === 64 ? key.slice(1) : key;
    setSafeOwnProp(result, baseName, p);
    result[`$${baseName}`] = p;
    result[`:${baseName}`] = p;
    result[`@${baseName}`] = p;
  }
  return result;
}

/**
 * Normalize query parameters specifically for `better-sqlite3` (bare key names without `$`/`:`/`@`).
 */
export function normalizeNativeSqliteParams(
  params?: unknown[] | Record<string, unknown>,
): unknown[] | Record<string, unknown> | undefined {
  if (!params) return undefined;

  if (Array.isArray(params)) {
    return params.map((p) => normalizeSingleParamValue(p));
  }

  const result: Record<string, unknown> = {};
  for (const key in params) {
    if (!Object.hasOwn(params, key)) continue;
    const p = normalizeSingleParamValue(params[key]);
    const c0 = key.charCodeAt(0);
    const baseName = c0 === 36 || c0 === 58 || c0 === 64 ? key.slice(1) : key;
    setSafeOwnProp(result, baseName, p);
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
  if (options.busyTimeout !== undefined) {
    if (!Number.isSafeInteger(options.busyTimeout) || options.busyTimeout < 0) {
      throw new ConfigurationError(
        `Invalid SQLite busyTimeout: ${String(options.busyTimeout)}`,
      );
    }
    executor.runPragma(`busy_timeout = ${String(options.busyTimeout)}`);
  }
  if (options.walMode) {
    executor.runPragma("journal_mode = WAL");
    executor.runPragma("synchronous = NORMAL");
  }
  if (options.foreignKeys !== undefined) {
    executor.runPragma(`foreign_keys = ${options.foreignKeys ? "ON" : "OFF"}`);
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
    executor.runPragma("synchronous = NORMAL");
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
