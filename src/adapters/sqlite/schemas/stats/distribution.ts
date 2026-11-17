import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";
import {
  LimitIntOptionalSchema,
  statsSingleColumnAliasFields,
  statsTableAliasFields,
  statsWhereFields,
} from "./topn-and-distinct.js";
import {
  coerceStatsNumber,
  preprocessFrequencyInput,
} from "./topn-distinct-preprocess.js";

export { preprocessFrequencyInput };

export {
  HistogramSchema,
  HistogramValidationSchema,
  HistogramCodeModeValidationSchema,
  StatsHistogramOutputSchema,
  preprocessHistogramDirectParams,
  preprocessHistogramCodeModeInput,
  preprocessHistogramInput,
  type HistogramInput,
} from "./groupby-and-histogram.js";
export {
  PercentileSchema,
  PercentileValidationSchema,
  PercentileCodeModeValidationSchema,
  StatsPercentileOutputSchema,
  preprocessPercentileDirectParams,
  preprocessPercentileCodeModeInput,
  preprocessPercentileInput,
  type PercentileInput,
} from "./percentile-and-correlation.js";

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

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, required fields, or field-level .default(...)
// so MCP tools/list exposes all properties and additionalProperties: false
// without rejecting or clobbering aliases during MCP SDK pre-handler parsing.
export const FrequencySchema = z
  .object({
    ...statsTableAliasFields,
    ...statsSingleColumnAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Column to count frequency"),
    limit: LimitIntOptionalSchema.describe(
      "Maximum number of frequency buckets to return (1-1000, default: 20)",
    ),
    n: LimitIntOptionalSchema.describe("Alias for limit"),
    top: LimitIntOptionalSchema.describe("Alias for limit"),
    count: LimitIntOptionalSchema.describe("Alias for limit"),
    max: LimitIntOptionalSchema.describe("Alias for limit"),
    maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
    maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
    ...statsWhereFields,
  })
  .strict();

export const FrequencyPostPreprocessSchema = FrequencySchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Column to count frequency"),
  limit: z.preprocess(
    coerceStatsNumber,
    z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(20)
      .describe("Maximum number of frequency buckets to return"),
  ),
}).strict();

export const FrequencyValidationSchema = z.preprocess(
  preprocessFrequencyInput,
  FrequencyPostPreprocessSchema,
);

export type FrequencyInput = z.infer<typeof FrequencyValidationSchema>;

