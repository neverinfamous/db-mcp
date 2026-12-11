/**
 * Vector Schema Coercion & Buffer/TypedArray Helpers
 */

import { isSetLike } from "../schema-container-guards.js";

export const stripOuterQuotes = (s: string): string => {
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
};

export const isDecimalNumberString = (s: string): boolean => {
  const trimmed = stripOuterQuotes(s);
  if (trimmed === "" || /^0[xbo]/i.test(trimmed)) return false;
  return Number.isFinite(Number(trimmed));
};

export const toNum = (v: unknown): unknown => {
  if (
    typeof v === "bigint" &&
    v >= BigInt(Number.MIN_SAFE_INTEGER) &&
    v <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(v);
  }
  const res =
    typeof v === "string" && isDecimalNumberString(v)
      ? Number(stripOuterQuotes(v))
      : v;
  return typeof res === "number" && Object.is(res, -0) ? 0 : res;
};

export const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]" ||
  Object.prototype.toString.call(val) === "[object SharedArrayBuffer]";

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]",
  "[object Float64Array]",
  "[object Int8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
]);

export const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object") return false;
  if (
    val instanceof Float32Array ||
    val instanceof Float64Array ||
    val instanceof Int8Array ||
    val instanceof Uint8ClampedArray ||
    val instanceof Int16Array ||
    val instanceof Uint16Array ||
    val instanceof Int32Array ||
    val instanceof Uint32Array
  ) {
    return true;
  }
  return NUMERIC_TYPED_ARRAY_TAGS.has(Object.prototype.toString.call(val));
};

export const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return tag === "[object BigInt64Array]" || tag === "[object BigUint64Array]";
};

export const isBinaryBufferOrView = (
  val: unknown,
): val is ArrayBuffer | ArrayBufferView => {
  if (val === null || typeof val !== "object") return false;
  if (
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    val instanceof DataView
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]"
  );
};

export const isMapInstance = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

export const isVectorLikeValue = (v: unknown): boolean =>
  Array.isArray(v) ||
  v instanceof Set ||
  Object.prototype.toString.call(v) === "[object Set]" ||
  isNumericTypedArray(v) ||
  isBigIntTypedArray(v) ||
  isBinaryBufferOrView(v) ||
  (typeof v === "string" && (v.trim().startsWith("[") || v.includes(",")));

const parseDelimitedVectorNumbers = (text: string): string[] | undefined => {
  if (!text.includes(",")) return undefined;
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return undefined;
  const cleaned = (/^\[.*\]$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed)
    .trim()
    .replace(/,\s*$/, "");
  if (cleaned.length === 0) return undefined;
  return cleaned.split(",").map((s) => s.trim());
};

const coerceStringVector = (val: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(val);
    if (Array.isArray(parsed)) {
      const items: readonly unknown[] = parsed;
      return items.map(toNum);
    }
    if (typeof parsed === "object" && parsed !== null) {
      return val;
    }
  } catch {
    /* ignore */
  }
  const parts = parseDelimitedVectorNumbers(val);
  return parts !== undefined ? parts.map(toNum) : val;
};

const tryDecodeBinaryFloat32 = (
  bytes: Uint8Array,
  str: string,
  val: unknown,
): unknown => {
  try {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    );
    const floatArray = new Float32Array(buffer);
    if (floatArray.length === 0) return val;
    const isAscii = /^[\t\n\r\x20-\x7E]*$/.test(str) && !str.includes("\uFFFD");
    const hasReasonableFloats = floatArray.every(
      (n) =>
        Number.isFinite(n) &&
        (n === 0 || (Math.abs(n) >= 1e-6 && Math.abs(n) <= 1e6)),
    );
    if (isAscii && !hasReasonableFloats) {
      return val;
    }
    return Array.from(floatArray, (n) => (Object.is(n, -0) ? 0 : n));
  } catch {
    return val;
  }
};

const UTF8_DECODER = new TextDecoder();

const coerceBinaryBufferVector = (val: ArrayBuffer | ArrayBufferView): unknown => {
  try {
    const bytes = isRawArrayBuffer(val)
      ? new Uint8Array(val)
      : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    if (bytes.byteLength === 0) {
      return [];
    }
    // Prevent OOM by slicing huge buffers. If it's a massive valid JSON array, it's out of scope for text parsing here anyway.
    const str =
      bytes.byteLength > 10 * 1024 * 1024
        ? UTF8_DECODER.decode(bytes.subarray(0, 1024))
        : UTF8_DECODER.decode(bytes);
    try {
      const parsed: unknown = JSON.parse(str);
      if (Array.isArray(parsed)) {
        const items: readonly unknown[] = parsed;
        return items.map(toNum);
      }
      return val;
    } catch {
      const parts = parseDelimitedVectorNumbers(str);
      if (parts?.every(isDecimalNumberString)) {
        return parts.map(toNum);
      }
      const isPrintableAscii = /^[\t\n\r\x20-\x7E]*$/.test(str);
      if (
        isPrintableAscii &&
        !str.includes("\uFFFD") &&
        (bytes.byteLength % 4 !== 0 ||
          /^[{[]/.test(str.trimStart()) ||
          /^[a-zA-Z0-9_\s,.;:!'"+-]*$/.test(str))
      ) {
        return val; // It's just a string, let Zod fail it.
      }
    }
    return tryDecodeBinaryFloat32(bytes, str, val);
  } catch {
    return val;
  }
};

export const coerceNumberArray = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (items.length === 1 && isVectorLikeValue(items[0])) {
      return coerceNumberArray(items[0]);
    }
    return items.map(toNum);
  }
  if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 1 && isVectorLikeValue(arr[0])) {
      return coerceNumberArray(arr[0]);
    }
    return arr.map(toNum);
  }
  if (typeof val === "string") {
    return coerceStringVector(val);
  }
  if (isNumericTypedArray(val)) {
    return Array.from(val, (n) => (Object.is(n, -0) ? 0 : n));
  }
  if (isBigIntTypedArray(val)) {
    return Array.from(val, (n) => toNum(n));
  }
  if (isBinaryBufferOrView(val)) {
    return coerceBinaryBufferVector(val);
  }
  return val;
};

export const coerceArray = (val: unknown): unknown => {
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    if (val.trim() !== "") return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [val];
  }
  return val;
};

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) {
    if (val.length === 1) return coerceNumber(val[0]);
  } else if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 1) return coerceNumber(arr[0]);
  } else if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
    const arr: unknown[] = isBigIntTypedArray(val)
      ? Array.from(val)
      : Array.from(val);
    if (arr.length === 1) return coerceNumber(arr[0]);
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    if (val.trim() === "") return val;
    if (!isDecimalNumberString(val)) return val;
    const n = Number(stripOuterQuotes(val));
    return Object.is(n, -0) ? 0 : n;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (val.length === 1) return coerceBoolean(val[0]);
  } else if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 1) return coerceBoolean(arr[0]);
  }
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
  if (typeof val === "string") {
    const lower = stripOuterQuotes(val).toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
  }
  return val;
};
