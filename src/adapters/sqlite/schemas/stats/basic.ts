import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceSelectColumns,
  DistinctPostPreprocessSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  preprocessDistinctInput,
  preprocessTopNInput,
  StatsDistinctOutputSchema,
  StatsTopNOutputSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
  type DistinctValuesInput,
  type TopNInput,
} from "./topn-and-distinct.js";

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

export {
  BasicStatsSchema,
  BasicStatsValidationSchema,
  StatsBasicOutputSchema,
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  preprocessBasicStatsInput,
  preprocessStatsCountInput,
  type BasicStatsInput,
  type StatsCountInput,
} from "./basic-and-count.js";

export {
  GroupByStatsSchema,
  GroupByStatsValidationSchema,
  StatsGroupByOutputSchema,
  preprocessGroupByStatsInput,
  type GroupByStatsInput,
} from "./groupby-and-histogram.js";

export {
  DistinctPostPreprocessSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  preprocessDistinctInput,
  preprocessTopNInput,
  StatsDistinctOutputSchema,
  StatsTopNOutputSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
  type DistinctValuesInput,
  type TopNInput,
};

/**
 * Integer aggregates outside ±(2^53 - 1) are returned as exact decimal strings
 * to avoid IEEE-754 precision loss; all other values are plain numbers.
 */
const ExactNumericSchema = z.union([z.number(), z.string()]);

export const StatsSummaryOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    summaries: z
      .array(
        z.object({
          column: z.string(),
          count: z.number().optional(),
          avg: z.number().nullable().optional(),
          min: ExactNumericSchema.nullable().optional(),
          max: ExactNumericSchema.nullable().optional(),
          error: z.string().optional(),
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

export const SummaryStatsSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  columns: z
    .preprocess(
      coerceSelectColumns,
      z.array(z.string().trim().min(1)).min(1).max(100).optional(),
    )
    .describe("Columns to summarize (default: all numeric)"),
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

export type SummaryStatsInput = z.infer<typeof SummaryStatsSchema>;

