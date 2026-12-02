import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import {
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  CodeModeOptString,
  DirectLimitInt,
  DirectOptString,
  LimitIntOptionalSchema,
  directSingleColumnAliasFields,
  directTableAliasFields,
  directWhereFields,
  statsSingleColumnAliasFields,
  statsTableAliasFields,
} from "./topn-and-distinct.js";
import { coerceStatsNumber } from "./topn-distinct-coercion.js";
import { preprocessFrequencyDirectParams } from "./topn-distinct-direct-preprocess.js";
import { preprocessFrequencyCodeModeInput } from "./topn-distinct-codemode-preprocess.js";

export {
  preprocessFrequencyDirectParams,
  preprocessFrequencyCodeModeInput,
  preprocessFrequencyCodeModeInput as preprocessFrequencyInput,
};

export {
  HistogramSchema,
  HistogramDirectPostPreprocessSchema,
  HistogramValidationSchema,
  HistogramCodeModePostPreprocessSchema,
  HistogramCodeModeValidationSchema,
  StatsHistogramOutputSchema,
  preprocessHistogramDirectBase,
  preprocessHistogramDirectParams,
  preprocessHistogramCodeModeInput,
  preprocessHistogramInput,
  type HistogramInput,
} from "./groupby-and-histogram.js";
export {
  PercentileSchema,
  PercentileDirectPostPreprocessSchema,
  PercentileValidationSchema,
  PercentileCodeModePostPreprocessSchema,
  PercentileCodeModeValidationSchema,
  StatsPercentileOutputSchema,
  preprocessPercentileDirectBase,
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
// without top-level z.preprocess, required fields, field-level .default(...),
// or Code Mode coercers so MCP tools/list exposes all properties and
// additionalProperties: false without rejecting or clobbering aliases.
export const FrequencySchema = z
  .object({
    ...directTableAliasFields,
    ...directSingleColumnAliasFields,
    column: DirectOptString.describe("Column to count frequency"),
    limit: DirectLimitInt.describe(
      "Maximum number of frequency buckets to return (1-1000, default: 20)",
    ),
    n: DirectLimitInt.describe("Alias for limit"),
    top: DirectLimitInt.describe("Alias for limit"),
    count: DirectLimitInt.describe("Alias for limit"),
    max: DirectLimitInt.describe("Alias for limit"),
    maxResults: DirectLimitInt.describe("Alias for limit"),
    maxRows: DirectLimitInt.describe("Alias for limit"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeNumber = (v: unknown): unknown =>
  shieldSymbol(coerceStatsNumber(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

export const FrequencyDirectPostPreprocessSchema = FrequencySchema.extend({
  table: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Column to count frequency"),
  limit: z
    .preprocess(
      shieldDirectNullOrSymbol,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe(
      "Maximum number of frequency buckets to return (1-1000, default: 20)",
    ),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_frequency`. */
export const FrequencyValidationSchema = buildValidatedPreprocessSchema(
  preprocessFrequencyDirectParams,
  INVALID_STATS_INPUT,
  FrequencyDirectPostPreprocessSchema,
);

export const FrequencyPostPreprocessSchema = FrequencySchema.extend({
  ...statsTableAliasFields,
  ...statsSingleColumnAliasFields,
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Column to count frequency"),
  limit: z
    .preprocess(
      shieldCodeModeNumber,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe(
      "Maximum number of frequency buckets to return (1-1000, default: 20)",
    ),
  n: LimitIntOptionalSchema.describe("Alias for limit"),
  top: LimitIntOptionalSchema.describe("Alias for limit"),
  count: LimitIntOptionalSchema.describe("Alias for limit"),
  max: LimitIntOptionalSchema.describe("Alias for limit"),
  maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
  maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
  conditions: z
    .preprocess(
      shieldCodeModeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_frequency`. */
export const FrequencyCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessFrequencyCodeModeInput,
    INVALID_STATS_INPUT,
    FrequencyPostPreprocessSchema,
  );

export type FrequencyInput = z.infer<typeof FrequencyValidationSchema>;

