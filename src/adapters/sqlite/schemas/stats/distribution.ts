import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const unwrapSingleValue = (v: unknown): unknown => {
  if (
    v instanceof Set ||
    Object.prototype.toString.call(v) === "[object Set]"
  ) {
    const arr = Array.from(v as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : v;
  }
  if (Array.isArray(v) && v.length === 1) {
    return v[0];
  }
  return v;
};

const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleValue(rawVal);
  if (typeof val === "number") {
    return val === 0 ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      const num = Number(val);
      return num === 0 ? 0 : num;
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (num === 0 ? 0 : num) : val;
  }
  return val;
};

const coerceOptionalNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleValue(rawVal);
  return val === null ? undefined : coerceNumber(val);
};

const coercePercentiles = (val: unknown): unknown => {
  if (typeof val === "number" && Number.isFinite(val)) {
    return [val === 0 ? 0 : val];
  }
  if (typeof val === "bigint" && val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
    const num = Number(val);
    return [num === 0 ? 0 : num];
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    (ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      Object.prototype.toString.call(val) !== "[object DataView]") ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      Object.prototype.toString.call(val),
    )
  ) {
    if (val instanceof Uint8Array) {
      const text = new TextDecoder().decode(val).trim();
      if (text.startsWith("[") && text.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          /* fall through to byte array */
        }
      }
    }
    return Array.from(val as ArrayLike<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[") || trimmed.endsWith("]")) {
      if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
        return val;
      }
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        const inner = trimmed.slice(1, -1).trim();
        if (inner === "") return [];
        return inner
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
    const unquotedSingle = trimmed.replace(/^["'`]+|["'`]+$/g, "").trim();
    if (unquotedSingle !== "" && !/^0[xbo]/i.test(unquotedSingle)) {
      const num = Number(unquotedSingle);
      if (Number.isFinite(num)) {
        return [num === 0 ? 0 : num];
      }
    }
  }
  return val;
};
export const StatsFrequencyOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    distinctValues: z.number().optional(),
    distribution: z
      .array(
        z.object({
          value: z.unknown(),
          frequency: z.number(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsPercentileOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    count: z.number().optional(),
    percentiles: z
      .array(
        z.object({
          percentile: z.number(),
          value: z.number().nullable(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsHistogramOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    range: z
      .object({
        min: z.number(),
        max: z.number(),
      })
      .optional(),
    bucketSize: z.number().optional(),
    buckets: z
      .array(
        z.object({
          bucket: z.number().optional(),
          min: z.number(),
          max: z.number(),
          count: z.number(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const nullToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ? undefined : unwrapped;
};

const nullOrBlankToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ||
    (typeof unwrapped === "string" &&
      unwrapped
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "")
    ? undefined
    : unwrapped;
};

export const HistogramSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Numeric column"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  buckets: z.preprocess(
    coerceOptionalNumber,
    z.number().int().min(1).max(100).optional().default(10).describe("Number of buckets"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const PercentileSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Numeric column"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  percentiles: z
    .preprocess(
      coercePercentiles,
      z
        .array(z.preprocess(coerceNumber, z.number().min(0).max(100)))
        .min(1)
        .max(100),
    )
    .describe("Percentiles to compute"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const FrequencySchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Column to count frequency"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  limit: z.preprocess(coerceOptionalNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum number of frequency buckets to return")),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullOrBlankToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export type HistogramInput = z.infer<typeof HistogramSchema>;

export type PercentileInput = z.infer<typeof PercentileSchema>;

export type FrequencyInput = z.infer<typeof FrequencySchema>;

