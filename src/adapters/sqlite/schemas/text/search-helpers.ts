/**
 * Text Search Coercion & Qualification Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLike } from "../schema-container-guards.js";
import {
  deriveTableFromQualifiedColumn,
  qualifyWithSchema,
  splitUnquotedDots,
  stripSurroundingQuotes,
  unwrapSingleColumnValue,
} from "./search-qualify-helpers.js";

export {
  deriveTableFromQualifiedColumn,
  qualifyWithSchema,
  splitUnquotedDots,
  stripSurroundingQuotes,
  unwrapSingleColumnValue,
};

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const unwrapSingleElement = (val: unknown): unknown => {
  if (isSetLike(val)) {
    const arr = Array.from(val);
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.length === 1 ? items[0] : val;
  }
  return val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val <= BigInt(Number.MAX_SAFE_INTEGER) &&
      val >= BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off")
      return false;
  }
  return val;
};

export const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]" ||
  Object.prototype.toString.call(val) === "[object SharedArrayBuffer]";

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]", "[object Float64Array]",
  "[object Int8Array]", "[object Uint8ClampedArray]",
  "[object Int16Array]", "[object Uint16Array]",
  "[object Int32Array]", "[object Uint32Array]",
]);

export const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object") return false;
  if (
    val instanceof Float32Array || val instanceof Float64Array ||
    val instanceof Int8Array || val instanceof Uint8ClampedArray ||
    val instanceof Int16Array || val instanceof Uint16Array ||
    val instanceof Int32Array || val instanceof Uint32Array
  ) {
    return true;
  }
  return NUMERIC_TYPED_ARRAY_TAGS.has(Object.prototype.toString.call(val));
};

export const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) return true;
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

const UTF8_DECODER = new TextDecoder();

export const coerceNumberArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.map(coerceNumber);
  }
  if (isSetLike(val)) {
    return Array.from(val).map(coerceNumber);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const items: readonly unknown[] = parsed;
        return items.map(coerceNumber);
      }
    } catch {
      /* ignore */
    }
    if (trimmed.includes(",")) {
      const hasOpen = trimmed.startsWith("[");
      const hasClose = trimmed.endsWith("]");
      if (hasOpen !== hasClose) return val;
      const cleaned = (hasOpen && hasClose ? trimmed.slice(1, -1) : trimmed)
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        if (parts.some((s) => s.length === 0)) return val;
        return parts.map(coerceNumber);
      }
    }
  } else if (isNumericTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBigIntTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBinaryBufferOrView(val)) {
    try {
      const bytes = isRawArrayBuffer(val)
        ? new Uint8Array(val)
        : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      const str =
        bytes.byteLength > 10 * 1024 * 1024
          ? UTF8_DECODER.decode(bytes.subarray(0, 1024))
          : UTF8_DECODER.decode(bytes);
      try {
        const parsed: unknown = JSON.parse(str);
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(coerceNumber);
        return val;
      } catch {
        const isPrintableAscii = /^[\x20-\x7E]*$/.test(str);
        if (isPrintableAscii && !str.includes("\uFFFD")) return val;
      }
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
      const floatArray = new Float32Array(buffer);
      if (floatArray.length > 0) return Array.from(floatArray).map(coerceNumber);
    } catch {
      /* ignore */
    }
  }
  return val;
};

export const coerceTechniques = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map((item) =>
            typeof item === "string"
              ? stripSurroundingQuotes(item).toLowerCase()
              : String(item),
          );
        }
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => stripSurroundingQuotes(s).toLowerCase())
        .filter(Boolean);
    }
    return [stripSurroundingQuotes(trimmed).toLowerCase()];
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.map((item) =>
      typeof item === "string"
        ? stripSurroundingQuotes(item).toLowerCase()
        : String(item),
    );
  }
  if (isSetLike(val)) {
    return Array.from(val).map((item) =>
      typeof item === "string"
        ? stripSurroundingQuotes(item).toLowerCase()
        : String(item),
    );
  }
  return val;
};

const tryParseWhereJsonString = (
  wc: string,
): unknown[] | Record<string, unknown> | undefined => {
  const trimmedWhere = wc.trim();
  const looksJson =
    (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
    (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"));
  if (!looksJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmedWhere);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return parsed;
    }
  } catch {
    // Leave as SQL whereClause
  }
  return undefined;
};

export const normalizeWherePolymorphism = (res: Record<string, unknown>): void => {
  if (res["conditions"] === undefined) {
    res["conditions"] = res["condition"] ?? res["filter"];
  }
  if (res["whereClause"] === undefined && res["where"] !== undefined) {
    res["whereClause"] = res["where"];
  }
  if (typeof res["conditions"] === "string") {
    const trimmed = res["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          res["conditions"] = parsed;
        } else {
          res["whereClause"] = res["conditions"];
          delete res["conditions"];
        }
      } catch {
        res["whereClause"] = res["conditions"];
        delete res["conditions"];
      }
    }
  } else if (res["whereClause"] !== undefined) {
    const wc = res["whereClause"];
    if (
      Array.isArray(wc) ||
      isRecord(wc) ||
      isSetLike(wc) ||
      wc instanceof Map ||
      Object.prototype.toString.call(wc) === "[object Map]"
    ) {
      res["conditions"] = wc;
      delete res["whereClause"];
    } else if (typeof wc === "string" && res["conditions"] === undefined) {
      const parsed = tryParseWhereJsonString(wc);
      if (parsed !== undefined) {
        res["conditions"] = parsed;
        delete res["whereClause"];
      }
    }
  }
};

export const pickAliasValue = (...vals: unknown[]): unknown => {
  for (const v of vals) {
    if (
      v !== undefined &&
      v !== null &&
      !(typeof v === "string" && v.trim() === "")
    ) {
      return v;
    }
  }
  return (
    vals.find((v) => v !== undefined && v !== null) ??
    vals.find((v) => v !== undefined)
  );
};
