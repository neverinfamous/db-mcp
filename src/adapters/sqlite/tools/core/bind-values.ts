/**
 * SQLite parameter-binding normalization.
 *
 * Shared by the upsert, batch-insert, and versioning (conditional update)
 * tools. Converts JS values into types both sql.js and better-sqlite3 can
 * bind, using runtime type guards (cross-realm safe) rather than casts.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";
import { quoteTableColumn } from "./convenience.js";
import { resolveConvenienceColumn } from "./convenience-columns.js";

function toStringTag(value: unknown): string {
  return Object.prototype.toString.call(value);
}

/** Date check that also accepts cross-realm instances (e.g. from the Code Mode sandbox) */
function isDate(value: unknown): value is Date {
  return value instanceof Date || toStringTag(value) === "[object Date]";
}

function isSetLike(value: object): value is Iterable<unknown> {
  return (
    (value instanceof Set || toStringTag(value) === "[object Set]") &&
    Symbol.iterator in value &&
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}

function isMapLike(value: object): value is Iterable<[unknown, unknown]> {
  return (
    (value instanceof Map || toStringTag(value) === "[object Map]") &&
    Symbol.iterator in value &&
    typeof Reflect.get(value, Symbol.iterator) === "function"
  );
}

function convertCollectionForJson(
  orig: object,
  convertedCollections: WeakMap<object, unknown>,
): { matched: boolean; value: unknown } {
  const cached = convertedCollections.get(orig);
  if (cached !== undefined) {
    return { matched: true, value: cached };
  }
  if (isSetLike(orig)) {
    const arr: unknown[] = [];
    convertedCollections.set(orig, arr);
    for (const item of orig) {
      arr.push(item);
    }
    return { matched: true, value: arr };
  }
  if (isMapLike(orig)) {
    const obj: Record<string, unknown> = {};
    convertedCollections.set(orig, obj);
    for (const [k, v] of orig) {
      Object.defineProperty(obj, String(k), {
        value: v,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return { matched: true, value: obj };
  }
  return { matched: false, value: undefined };
}

/** True when every element is an integer byte value (0–255) */
function isByteValues(data: unknown[]): data is number[] {
  return data.every(
    (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
  );
}

/** Decode a JSON-serialized Buffer (`{ type: "Buffer", data: [...] }`) */
function decodeSerializedBuffer(data: unknown): Buffer {
  if (!Array.isArray(data)) {
    throw new ValidationError("Malformed buffer object: 'data' must be an array of integers.");
  }
  if (!isByteValues(data)) {
    throw new ValidationError(
      "Malformed buffer object: 'data' array contains invalid integers (must be 0-255).",
    );
  }
  try {
    return Buffer.from(data);
  } catch {
    throw new ValidationError("Malformed buffer data array provided.");
  }
}

function stringifyObject(value: object): string {
  try {
    const convertedCollections = new WeakMap<object, unknown>();
    return JSON.stringify(
      value,
      function (this: unknown, key: string, val: unknown) {
        const orig: unknown =
          typeof this === "object" && this !== null
            ? Reflect.get(this, key)
            : val;
        if (typeof orig === "number" && !Number.isFinite(orig)) {
          throw new ValidationError(
            `Invalid numeric value (${String(orig)}): must be a finite number`,
          );
        }
        if (isDate(orig) && isNaN(orig.getTime())) {
          throw new ValidationError("Invalid Date provided to normalizeValue");
        }
        if (orig !== null && typeof orig === "object") {
          const converted = convertCollectionForJson(orig, convertedCollections);
          if (converted.matched) {
            return converted.value;
          }
        }
        return val;
      },
    );
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes("circular")) {
      throw new ValidationError("Cannot stringify circular objects to JSON.");
    }
    throw new ValidationError(msg);
  }
}

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

/**
 * Normalize a JS value for SQLite parameter binding.
 *
 * - `null`/`undefined` → `null`
 * - `Date` → ISO-8601 string (invalid dates throw)
 * - Buffers, typed arrays, DataViews, ArrayBuffers → `Buffer`
 * - JSON-serialized Buffers (`{ type: "Buffer", data }`) → `Buffer`
 * - Other objects → JSON string
 * - Finite numbers (normalizing `-0` to `0`), safe-range BigInts, strings, booleans → normalized/unchanged
 */
export function normalizeBindValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) {
      throw new ValidationError(
        `Invalid numeric value (${String(v)}): must be a finite number`,
      );
    }
    return Object.is(v, -0) ? 0 : v;
  }
  if (typeof v === "bigint") {
    if (v < MIN_SQLITE_INT64 || v > MAX_SQLITE_INT64) {
      throw new ValidationError(
        `BigInt value (${v.toString()}) exceeds SQLite 64-bit signed integer range`,
      );
    }
    return v;
  }
  if (isDate(v)) {
    if (isNaN(v.getTime())) throw new ValidationError("Invalid Date provided to normalizeValue");
    return v.toISOString();
  }
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  // Covers typed arrays and DataViews, including cross-realm instances
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (typeof v === "object" && "buffer" in v && "byteLength" in v && "byteOffset" in v) {
    // View-like objects that ArrayBuffer.isView does not recognise
    if (isArrayBuffer(v.buffer)) {
      return Buffer.from(v.buffer, Number(v.byteOffset), Number(v.byteLength));
    }
  }
  if (isArrayBuffer(v)) return Buffer.from(v);

  if (typeof v === "object") {
    if ("type" in v && v.type === "Buffer" && "data" in v) {
      return decodeSerializedBuffer(v.data);
    }
    return stringifyObject(v);
  }
  return v;
}

export async function getTableColumnMap(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
): Promise<Map<string, string>> {
  const existing = new Map<string, string>();
  try {
    const pragmaRes = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [table, schema],
    );
    for (const row of pragmaRes.rows ?? []) {
      if (typeof row["name"] === "string") {
        existing.set(row["name"].toLowerCase(), row["name"]);
      }
    }
  } catch {
    // Ignore pragma errors
  }
  return existing;
}

export function quoteWriteColumn(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
  existingColumns?: ReadonlyMap<string, string>,
): string {
  const trimmedRef = colRef.trim();
  const rawUnquoted = unquoteIdentifier(trimmedRef);
  if (rawUnquoted.trim() === "") {
    throw new ValidationError(
      "Column name cannot be empty",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);
  if (existingColumns !== undefined) {
    const exactMatch = existingColumns.get(rawUnquoted.toLowerCase());
    if (exactMatch !== undefined) {
      return quoteSingleIdentifier(exactMatch);
    }
  }
  const tableQuoted = quoteTableColumn(
    colRef,
    resolvedTableName,
    resolvedSchema,
  );
  if (existingColumns !== undefined) {
    const bareMatch = existingColumns.get(
      unquoteIdentifier(tableQuoted).toLowerCase(),
    );
    if (bareMatch !== undefined) {
      return quoteSingleIdentifier(bareMatch);
    }
  }
  return tableQuoted;
}

export function formatReturningColumn(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
  existingColumns?: ReadonlyMap<string, string>,
): string {
  if (colRef.trim() === "*") return "*";
  const safeCol = quoteWriteColumn(
    colRef,
    resolvedTableName,
    resolvedSchema,
    existingColumns,
  );
  const unquoted = unquoteIdentifier(safeCol);
  if (
    unquoted === "*" &&
    !/["'`\]]\s*$/.test(colRef.trim()) &&
    !existingColumns?.has("*")
  ) {
    return "*";
  }
  if (
    /^(rowid|_rowid_|oid)$/i.test(unquoted) &&
    !existingColumns?.has(unquoted.toLowerCase())
  ) {
    return `${safeCol} AS ${safeCol}`;
  }
  return safeCol;
}

/**
 * Validate every explicit column in a `returning` array before executing a write.
 * Prevents silent success on WASM (sql.js) where SQLite DQS_DML treats double-quoted
 * nonexistent identifiers in `RETURNING` as string literals.
 */
export async function validateReturningColumns(
  adapter: SqliteAdapter,
  rawTable: string,
  target: { safeTable: string; schema: string; table: string },
  returning: boolean | string[] | undefined,
  existingCols: ReadonlyMap<string, string>,
  isCodeMode = false,
): Promise<void> {
  if (!Array.isArray(returning) || returning.length === 0) return;
  await returning.reduce<Promise<void>>(async (chain, colRef) => {
    await chain;
    const formatted = formatReturningColumn(
      colRef,
      target.table,
      target.schema,
      existingCols,
    );
    if (formatted !== "*") {
      await resolveConvenienceColumn(
        adapter,
        rawTable,
        target,
        colRef,
        isCodeMode,
      );
    }
  }, Promise.resolve());
}
