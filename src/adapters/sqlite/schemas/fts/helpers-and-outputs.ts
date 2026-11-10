import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

/**
 * sqlite_fts_create output
 */

export const stripSurroundingQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();

export const unwrapSingleScalar = (val: unknown): unknown => {
  if (Array.isArray(val) && val.length === 1) return val[0];
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1) return arr[0];
  }
  return val;
};

export const coerceEnumValues =
  (allowed: readonly string[]) =>
  (rawVal: unknown): unknown => {
    const val = unwrapSingleScalar(rawVal);
    if (val === null) return undefined;
    if (typeof val === "string") {
      const lower = stripSurroundingQuotes(val).toLowerCase();
      return allowed.includes(lower) ? lower : val;
    }
    return val;
  };

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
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
    const trimmed = stripSurroundingQuotes(val);
    if (trimmed === "") return undefined;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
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
    const lower = stripSurroundingQuotes(val).toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off")
      return false;
  }
  return val;
};

export const coerceColumnSize = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "boolean") {
    return val ? 1 : 0;
  }
  if (typeof val === "string") {
    const lower = stripSurroundingQuotes(val).toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "yes" || lower === "on") return 1;
    if (lower === "false" || lower === "no" || lower === "off") return 0;
  }
  return coerceNumber(val);
};

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]",
  "[object Float64Array]",
  "[object Int8Array]",
  "[object Uint8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
]);

export const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object" || Buffer.isBuffer(val)) {
    return false;
  }
  if (
    val instanceof Float32Array ||
    val instanceof Float64Array ||
    val instanceof Int8Array ||
    val instanceof Uint8Array ||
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

export const coerceNumberArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  const rawVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : val;
  if (Array.isArray(rawVal)) {
    return (rawVal as unknown[]).map((item) =>
      typeof item === "string" && item.trim() === "" ? item : coerceNumber(item),
    );
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed === "") return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return (parsed as unknown[]).map((item) =>
          typeof item === "string" && item.trim() === ""
            ? item
            : coerceNumber(item),
        );
      }
    } catch {
      /* ignore */
    }
    if (trimmed.includes(",")) {
      const hasOpen = trimmed.startsWith("[");
      const hasClose = trimmed.endsWith("]");
      if (hasOpen !== hasClose) return rawVal;
      const cleaned = (hasOpen && hasClose ? trimmed.slice(1, -1) : trimmed)
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        if (parts.some((s) => s.length === 0)) return rawVal;
        return parts.map(coerceNumber);
      }
    }
  } else if (isNumericTypedArray(rawVal)) {
    return Array.from(rawVal).map(coerceNumber);
  } else if (isBigIntTypedArray(rawVal)) {
    return Array.from(rawVal).map(coerceNumber);
  }
  return rawVal;
};

export const FtsCreateOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
    triggersCreated: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Result item with rank/bm25 for FTS search
 */
const FtsResultSchema = z
  .object({
    rank: z.number().nullable().optional(),
    bm25: z.number().nullable().optional(),
  })
  .loose();

/**
 * sqlite_fts_search output
 */
export const FtsSearchOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(FtsResultSchema).optional(),
    nextCursor: z.string().optional(),
    facets: z.record(z.string(), z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_rebuild output
 */
export const FtsRebuildOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_headline output
 */
export const FtsHeadlineOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z
      .array(
        z
          .object({
            headline: z.string().nullable().optional(),
            snippet: z.string().nullable().optional(),
            rank: z.number().nullable().optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Shared Input Helpers
// =============================================================================

export const splitTopLevelCommaList = (input: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ",") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

export const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

export const pickFtsAlias = (...vals: unknown[]): unknown => {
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
