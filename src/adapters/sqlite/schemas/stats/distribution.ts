import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

export {
  HistogramSchema,
  HistogramValidationSchema,
  StatsHistogramOutputSchema,
  preprocessHistogramInput,
  type HistogramInput,
} from "./groupby-and-histogram.js";
export {
  PercentileSchema,
  PercentileValidationSchema,
  StatsPercentileOutputSchema,
  preprocessPercentileInput,
  type PercentileInput,
} from "./percentile-and-correlation.js";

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

export type FrequencyInput = z.infer<typeof FrequencySchema>;

