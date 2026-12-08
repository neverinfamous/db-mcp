/**
 * Vector Schema ID, Metadata, Table Scope, and Metric Normalization Helpers
 */

import { isMapLike, isSetLike } from "../schema-container-guards.js";
import {
  isBigIntTypedArray,
  isDecimalNumberString,
  isNumericTypedArray,
} from "./helpers-coercion.js";
export {
  applyVectorTableScope,
  normalizeVectorMetric,
  normalizeVectorWhereFields,
  scopeVectorTableName,
} from "./vector-scope-helpers.js";

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

const isCollectionOrTypedId = (v: unknown): boolean =>
  Array.isArray(v) ||
  isSetLike(v) ||
  isUint8IdView(v) ||
  isNumericTypedArray(v) ||
  isBigIntTypedArray(v);

export const coerceVectorId = (val: unknown): unknown => {
  if (isCollectionOrTypedId(val)) {
    const flattened: unknown[] = [];
    flattenDeleteIdItem(val, flattened);
    return flattened.length === 1 ? flattened[0] : val;
  }
  if (typeof val === "number" && Object.is(val, -0)) return 0;
  if (typeof val === "bigint") {
    if (val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64) return val;
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  return val;
};

export const toSafeIdNum = (v: unknown): unknown => {
  if (typeof v !== "string" || !isDecimalNumberString(v)) return v;
  const trimmed = v.trim();
  const num = Number(trimmed);
  if (/^[+-]?\d+$/.test(trimmed) && !Number.isSafeInteger(num)) return trimmed;
  return Object.is(num, -0) ? 0 : num;
};

const isUint8IdView = (v: unknown): v is Uint8Array =>
  v instanceof Uint8Array ||
  Object.prototype.toString.call(v) === "[object Uint8Array]";

const UTF8_DECODER = new TextDecoder();

const coerceUint8DeleteIds = (bytes: Uint8Array): unknown[] => {
  if (bytes.byteLength >= 2) {
    try {
      const str = UTF8_DECODER.decode(bytes).trim();
      if (str.startsWith("[") && str.endsWith("]")) {
        const parsed = coerceDeleteIds(str);
        if (Array.isArray(parsed)) return parsed as unknown[];
      }
    } catch {
      /* fall through to byte elements */
    }
  }
  return Array.from(bytes).map(coerceVectorId);
};

const flattenDeleteIdItem = (item: unknown, out: unknown[]): void => {
  if (Array.isArray(item)) {
    const items: readonly unknown[] = item;
    for (const sub of items) flattenDeleteIdItem(sub, out);
    return;
  }
  if (isSetLike(item)) {
    for (const sub of item) flattenDeleteIdItem(sub, out);
    return;
  }
  if (isUint8IdView(item)) {
    for (const sub of coerceUint8DeleteIds(item)) out.push(sub);
    return;
  }
  if (isNumericTypedArray(item) || isBigIntTypedArray(item)) {
    const typed: readonly unknown[] = isBigIntTypedArray(item)
      ? Array.from(item)
      : Array.from(item);
    for (const sub of typed) {
      out.push(coerceVectorId(sub));
    }
    return;
  }
  out.push(coerceVectorId(item));
};

export const coerceGetVectorId = coerceVectorId;

export const coerceDeleteIds = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    const flattened: unknown[] = [];
    for (const item of items) flattenDeleteIdItem(item, flattened);
    return flattened;
  }
  if (isSetLike(val)) {
    const flattened: unknown[] = [];
    for (const item of val) {
      flattenDeleteIdItem(item, flattened);
    }
    return flattened;
  }
  if (isUint8IdView(val)) return coerceUint8DeleteIds(val);
  if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
    const typed: readonly unknown[] = isBigIntTypedArray(val)
      ? Array.from(val)
      : Array.from(val);
    return typed.map(coerceVectorId);
  }
  if (typeof val === "bigint") {
    const coerced = coerceVectorId(val);
    return typeof coerced === "bigint" ? val : [coerced];
  }
  if (typeof val === "string") {
    const hasUnsafeIntToken = /(?<!["'\w.-])[+-]?\d{16,}(?!["'\w.-])/.test(val);
    if (!hasUnsafeIntToken) {
      try {
        const parsed = JSON.parse(val) as unknown;
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(coerceVectorId);
      } catch {
        /* ignore */
      }
    }
    const trimmed = val.trim();
    if (/^\[.*\]$/s.test(trimmed)) {
      const inner = trimmed.slice(1, -1).trim();
      if (inner === "") return [];
      const parts = inner
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        return parts.map((p) =>
          (p.startsWith('"') && p.endsWith('"')) ||
          (p.startsWith("'") && p.endsWith("'"))
            ? p.slice(1, -1)
            : toSafeIdNum(p),
        );
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const isQuotedPart = (p: string): boolean =>
        (p.startsWith('"') && p.endsWith('"') && p.length >= 2) ||
        (p.startsWith("'") && p.endsWith("'") && p.length >= 2);
      if (
        parts.length > 1 &&
        parts.every((p) => isDecimalNumberString(p) || isQuotedPart(p))
      ) {
        return parts.map((p) =>
          isQuotedPart(p) ? p.slice(1, -1) : toSafeIdNum(p),
        );
      }
    }
    if (trimmed !== "") return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [coerceVectorId(val)];
  }
  return val;
};

export const splitQuoteAwareReturnColumns = (s: string): string[] | null => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (s[i + 1] === quoteChar) {
          current += s[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (bracketDepth > 0) {
      current += ch;
      if (ch === "]") bracketDepth--;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === ",") {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  if (quoteChar !== null || bracketDepth > 0) return null;
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
};

export const coerceReturnColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) return val;
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    if (val.trim() === "") return val;
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    if (val.includes(",")) {
      const parts = splitQuoteAwareReturnColumns(val);
      if (parts !== null && parts.length > 1) {
        return parts;
      }
    }
    return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [String(val)];
  }
  return val;
};

export const coerceVectorMetadata = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isMapLike(val)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of val) {
      out[String(k)] = v;
    }
    return out;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          return parsed;
        }
      } catch {
        /* fall through to let Zod report expected record */
      }
    }
  }
  return val;
};
