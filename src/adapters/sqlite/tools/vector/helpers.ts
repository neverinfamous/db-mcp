/**
 * Vector Math Helpers
 *
 * Pure math functions for vector similarity and distance calculations.
 */

import { isSet } from "node:util/types";
import { DbMcpError, ErrorCategory } from "../../../../utils/errors/index.js";

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }

  let maxA = 0;
  let maxB = 0;
  for (let i = 0; i < a.length; i++) {
    const absA = Math.abs(a[i] ?? 0);
    if (absA > maxA) maxA = absA;
    
    const absB = Math.abs(b[i] ?? 0);
    if (absB > maxB) maxB = absB;
  }

  if (maxA === 0 || maxB === 0) {
    throw new DbMcpError(
      "Cannot calculate cosine similarity with a zero vector",
      "ZERO_VECTOR",
      ErrorCategory.VALIDATION
    );
  }

  let sumA = 0;
  let sumB = 0;
  let dotScaled = 0;
  for (let i = 0; i < a.length; i++) {
    const scaledA = (a[i] ?? 0) / maxA;
    const scaledB = (b[i] ?? 0) / maxB;
    sumA += scaledA * scaledA;
    sumB += scaledB * scaledB;
    dotScaled += scaledA * scaledB;
  }

  const denom = sumA === sumB ? sumA : Math.sqrt(sumA * sumB);
  if (denom === 0 || Number.isNaN(denom)) return 0;

  const dotProd = dotScaled / denom;
  return Math.max(-1, Math.min(1, dotProd));
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (diff > max) max = diff;
  }
  if (max === 0) return 0;
  if (!Number.isFinite(max)) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const scaled = ((a[i] ?? 0) - (b[i] ?? 0)) / max;
    sum += scaled * scaled;
  }
  return max * Math.sqrt(sum);
}

export function dotProduct(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new DbMcpError(
      "Vector dimensions must match",
      "VECTOR_MISMATCH",
      ErrorCategory.VALIDATION,
    );
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  if (!Number.isFinite(sum)) {
    let maxA = 0;
    let maxB = 0;
    for (let i = 0; i < a.length; i++) {
      const absA = Math.abs(a[i] ?? 0);
      if (absA > maxA) maxA = absA;
      const absB = Math.abs(b[i] ?? 0);
      if (absB > maxB) maxB = absB;
    }
    if (maxA === 0 || maxB === 0) return 0;
    if (Number.isFinite(maxA) && Number.isFinite(maxB)) {
      let scaledSum = 0;
      for (let i = 0; i < a.length; i++) {
        scaledSum += ((a[i] ?? 0) / maxA) * ((b[i] ?? 0) / maxB);
      }
      if (scaledSum === 0) return 0;
      const combinedScale = maxA * maxB;
      if (Number.isFinite(combinedScale)) {
        sum = scaledSum * combinedScale;
      } else {
        const largerScale = Math.max(maxA, maxB);
        const smallerScale = Math.min(maxA, maxB);
        sum =
          Math.abs(scaledSum) < 1
            ? scaledSum * largerScale * smallerScale
            : scaledSum * smallerScale * largerScale;
      }
    }
  }
  return Object.is(sum, -0) ? 0 : sum;
}

export function vectorMagnitude(v: number[]): number {
  let max = 0;
  for (const val of v) {
    const abs = Math.abs(val ?? 0);
    if (abs > max) max = abs;
  }
  if (max === 0) return 0;
  
  let sum = 0;
  for (const val of v) {
    const scaled = (val ?? 0) / max;
    sum += scaled * scaled;
  }
  return max * Math.sqrt(sum);
}

export function normalizeVector(v: number[]): number[] {
  let max = 0;
  for (const val of v) {
    const abs = Math.abs(val ?? 0);
    if (abs > max) max = abs;
  }
  if (max === 0) {
    throw new DbMcpError(
      "Cannot normalize a zero vector",
      "ZERO_VECTOR",
      ErrorCategory.VALIDATION
    );
  }

  let sum = 0;
  for (const val of v) {
    const scaled = (val ?? 0) / max;
    sum += scaled * scaled;
  }

  const sqrtSum = Math.sqrt(sum);
  if (sqrtSum === 0 || Number.isNaN(sqrtSum)) return v;

  // Avoid subnormal rounding loss in `max * sqrtSum` when all components are subnormal.
  const minNormalFloat64 = 2 ** -1022;
  const mag = max * sqrtSum;
  const useDirectMag = Number.isFinite(mag) && max >= minNormalFloat64;

  return v.map((val) => {
    const res = useDirectMag ? (val ?? 0) / mag : (val ?? 0) / max / sqrtSum;
    return Object.is(res, -0) ? 0 : res;
  });
}

const strictNum = (n: unknown): number => {
  if (typeof n === "number") return n;
  if (
    typeof n === "bigint" &&
    n >= BigInt(Number.MIN_SAFE_INTEGER) &&
    n <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return Number(n);
  }
  if (typeof n === "string") {
    const t = n.trim();
    const unquoted =
      t.length >= 2 &&
      ((t.startsWith('"') && t.endsWith('"')) ||
        (t.startsWith("'") && t.endsWith("'")) ||
        (t.startsWith("`") && t.endsWith("`")))
        ? t.slice(1, -1).trim()
        : t;
    if (unquoted !== "" && !/^0[xbo]/i.test(unquoted)) return Number(unquoted);
  }
  return NaN;
};

const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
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

const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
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

const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return tag === "[object BigInt64Array]" || tag === "[object BigUint64Array]";
};

const isBinaryBufferOrView = (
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

function parseCommaDelimitedVector(
  text: string,
  requireAllFinite: boolean,
): number[] | undefined {
  if (!text.includes(",")) return undefined;
  const trimmed = text.trim();
  const cleaned = (/^\[.*\]$/s.test(trimmed) ? trimmed.slice(1, -1) : trimmed)
    .trim()
    .replace(/,\s*$/, "");
  if (cleaned.length === 0) return undefined;
  const nums = cleaned.split(",").map((s) => strictNum(s.trim()));
  if (requireAllFinite && (nums.length === 0 || !nums.every((n) => Number.isFinite(n)))) {
    return undefined;
  }
  return nums;
}

const UTF8_DECODER = new TextDecoder();

function isAsciiWhitespaceOrPrintable(bytes: Uint8Array): boolean {
  const len = bytes.byteLength > 10 * 1024 * 1024 ? 1024 : bytes.byteLength;
  for (let i = 0; i < len; i++) {
    const b = bytes[i] ?? 0;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      continue;
    }
    return false;
  }
  return true;
}

function toFloat32View(bytes: Uint8Array): Float32Array {
  if (bytes.byteOffset % 4 === 0 && bytes.byteLength % 4 === 0) {
    return new Float32Array(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength / 4,
    );
  }
  return new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
}

function parseBinaryBufferVector(
  value: ArrayBuffer | ArrayBufferView,
): number[] | undefined {
  const bytes = isRawArrayBuffer(value)
    ? new Uint8Array(value)
    : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.byteLength === 0) return undefined;
  if (bytes.byteLength % 4 === 0 && !isAsciiWhitespaceOrPrintable(bytes)) {
    return Array.from(toFloat32View(bytes));
  }
  let str = "";
  try {
    str =
      bytes.byteLength > 10 * 1024 * 1024
        ? UTF8_DECODER.decode(bytes.subarray(0, 1024))
        : UTF8_DECODER.decode(bytes);
    const parsed: unknown = JSON.parse(str);
    if (Array.isArray(parsed)) {
      return parsed.map(strictNum);
    }
  } catch {
    const csvNums = parseCommaDelimitedVector(str, true);
    if (csvNums !== undefined) return csvNums;

    if (str !== "") {
      const isPrintableAscii = /^[\t\n\r\x20-\x7E]*$/.test(str);
      if (
        isPrintableAscii &&
        !str.includes("\uFFFD") &&
        (bytes.byteLength % 4 !== 0 ||
          /^[{[]/.test(str.trimStart()) ||
          /^[a-zA-Z0-9_\s,.;:!'"+-]*$/.test(str))
      ) {
        throw new DbMcpError(
          "Invalid vector format",
          "VECTOR_INVALID",
          ErrorCategory.VALIDATION,
        );
      }
    }

    const floatArray = toFloat32View(bytes);
    if (floatArray.length === 0) return undefined;
    if (
      str !== "" &&
      /^[\t\n\r\x20-\x7E]*$/.test(str) &&
      !str.includes("\uFFFD") &&
      !floatArray.every(
        (n) =>
          Number.isFinite(n) &&
          (n === 0 || (Math.abs(n) >= 1e-6 && Math.abs(n) <= 1e6)),
      )
    ) {
      throw new DbMcpError(
        "Invalid vector format",
        "VECTOR_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    return Array.from(floatArray);
  }
  return undefined;
}

export function parseVector(value: unknown): number[] {
  let result: number[] | undefined;

  if (Array.isArray(value)) {
    result = value.map(strictNum);
  } else if (isSet(value)) {
    result = Array.from(value, strictNum);
  } else if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        result = parsed.map(strictNum);
      }
    } catch {
      // Not valid JSON
    }
    result ??= parseCommaDelimitedVector(value, false);
  } else if (isNumericTypedArray(value)) {
    result = Array.from(value);
  } else if (isBigIntTypedArray(value)) {
    result = Array.from(value, strictNum);
  } else if (isBinaryBufferOrView(value)) {
    result = parseBinaryBufferVector(value);
  }

  if (result !== undefined) {
    if (result.length === 0) {
      throw new DbMcpError(
        "Invalid vector format: vector cannot be empty",
        "VECTOR_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    if (result.some((n) => Number.isNaN(n) || !Number.isFinite(n))) {
      throw new DbMcpError(
        "Invalid vector format: contains non-finite numbers",
        "VECTOR_INVALID",
        ErrorCategory.VALIDATION,
      );
    }
    return result.map((n) => (Object.is(n, -0) ? 0 : n));
  }

  throw new DbMcpError(
    "Invalid vector format",
    "VECTOR_INVALID",
    ErrorCategory.VALIDATION,
  );
}

import { isJsonbSupported } from "../../json-utils.js";

/**
 * Get the SQL condition to check if a value is a valid JSON array, handling SQLite < 3.45.0
 * In 3.45.0+, json_valid(col, 9) checks RFC-8259 JSON or JSONB, combined with json_type(col) = 'array'.
 * In < 3.45.0, we must use json_valid(col) AND json_type(col) = 'array'.
 */
export function getJsonArrayValidCondition(col: string): string {
  if (isJsonbSupported()) {
    return `(CASE WHEN json_valid(${col}, 9) THEN json_type(${col}) = 'array' ELSE 0 END)`;
  }
  return `(CASE WHEN json_valid(${col}) THEN json_type(${col}) = 'array' ELSE 0 END)`;
}

/**
 * Get the SQL condition to check if a value is a raw binary vector BLOB (not a JSONB value).
 */
export function getBlobVectorValidCondition(col: string): string {
  if (isJsonbSupported()) {
    return `(typeof(${col}) = 'blob' AND NOT json_valid(${col}, 9))`;
  }
  return `(typeof(${col}) = 'blob' AND NOT json_valid(${col}))`;
}

/**
 * Get the SQL SELECT expression for reading a vector column:
 * - Valid JSON/JSONB arrays are converted to JSON text via json(col)
 * - Valid JSON/JSONB non-arrays (e.g. JSONB objects/scalars) evaluate to '{}' so parseVector rejects them as VECTOR_INVALID
 * - NULL or raw binary BLOBs are returned as-is
 */
export function getVectorSelectExpression(col: string): string {
  if (isJsonbSupported()) {
    return `CASE WHEN json_valid(${col}, 9) THEN CASE WHEN json_type(${col}) = 'array' THEN json(${col}) ELSE '{}' END ELSE ${col} END`;
  }
  return `CASE WHEN json_valid(${col}) THEN CASE WHEN json_type(${col}) = 'array' THEN json(${col}) ELSE '{}' END ELSE ${col} END`;
}

