/**
 * SQLite parameter-binding normalization.
 *
 * Shared by the upsert, batch-insert, and versioning (conditional update)
 * tools. Converts JS values into types both sql.js and better-sqlite3 can
 * bind, using runtime type guards (cross-realm safe) rather than casts.
 */

import { ValidationError } from "../../../../utils/errors/index.js";

function toStringTag(value: unknown): string {
  return Object.prototype.toString.call(value);
}

/** ArrayBuffer check that also accepts cross-realm instances (e.g. from the Code Mode sandbox) */
function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return value instanceof ArrayBuffer || toStringTag(value) === "[object ArrayBuffer]";
}

/** Date check that also accepts cross-realm instances (e.g. from the Code Mode sandbox) */
function isDate(value: unknown): value is Date {
  return value instanceof Date || toStringTag(value) === "[object Date]";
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

/**
 * Normalize a JS value for SQLite parameter binding.
 *
 * - `null`/`undefined` → `null`
 * - `Date` → ISO-8601 string (invalid dates throw)
 * - Buffers, typed arrays, DataViews, ArrayBuffers → `Buffer`
 * - JSON-serialized Buffers (`{ type: "Buffer", data }`) → `Buffer`
 * - Other objects → JSON string
 * - Primitives → unchanged
 */
const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

export function normalizeBindValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" && !Number.isFinite(v)) {
    throw new ValidationError(
      `Invalid numeric value (${String(v)}): must be a finite number`,
    );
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
