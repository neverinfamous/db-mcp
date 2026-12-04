/**
 * Dual-Schema Contract & Output Schema for sqlite_stats_sample
 *
 * - `StatsSampleSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all properties, descriptions, and
 *   `additionalProperties: false`.
 * - `StatsSampleValidationSchema`: Direct MCP handler validation schema
 *   rejecting containers/non-plain/`snake_case` inputs and resolving aliases literally.
 * - `StatsSampleCodeModeValidationSchema`: Code Mode handler validation schema
 *   resolving `snake_case` keys, tuple/Map/Set inputs, scalar coercions,
 *   argument swaps, and dotted shorthands.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  shieldArraySymbols,
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";
import {
  CodeModeOptString,
  DirectOptString,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import { DirectPositiveIntOptional } from "./window-cumulative-direct-preprocess.js";
import {
  DirectRowNumberSelectColsSchema,
  DirectWindowIdentifierSchema,
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import {
  DirectSampleColumnOrSelectAliasSchema,
  DirectSampleFractionSchema,
  DirectSamplePercentageSchema,
  DirectSampleSeedSchema,
  DirectSamplingMethodSchema,
  SAMPLE_DIRECT_ALIAS_MAP,
  SamplingMethodEnumSchema,
  preprocessSampleDirectParams,
  rejectBlankDirectSampleAliases,
} from "./sample-direct-preprocess.js";
import {
  SAMPLING_METHOD_MAP,
  coerceSampleColumnOrSelectAlias,
  coerceSamplingMethod,
  parseSelectColumnsString,
  preprocessSampleInput,
  preprocessSamplePreSplit,
  splitSampleDottedRef,
} from "./sample-preprocess.js";

export {
  SAMPLE_DIRECT_ALIAS_MAP,
  SAMPLING_METHOD_MAP,
  SamplingMethodEnumSchema,
  coerceSampleColumnOrSelectAlias,
  coerceSamplingMethod,
  parseSelectColumnsString,
  preprocessSampleDirectParams,
  preprocessSampleInput,
  preprocessSamplePreSplit,
  preprocessSampleInput as resolveSampleAliases,
  rejectBlankDirectSampleAliases,
  splitSampleDottedRef,
};

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeMethod = (v: unknown): unknown =>
  shieldSymbol(coerceSamplingMethod(v));

const shieldCodeModeNumber = (v: unknown): unknown =>
  shieldSymbol(coerceStatsNumber(v));

const shieldCodeModeSelectCols = (v: unknown): unknown =>
  shieldArraySymbols(coerceSelectColumns(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

const SampleFractionOptionalSchema = z.preprocess(
  shieldCodeModeNumber,
  z.number().gt(0).lte(1).optional(),
);

const SamplePercentageOptionalSchema = z.preprocess(
  shieldCodeModeNumber,
  z.number().gt(0).lte(100).optional(),
);

const SampleSeedOptionalSchema = z.preprocess(
  shieldCodeModeNumber,
  z.number().optional(),
);

const SampleCodeModeSelectColsSchema = z.preprocess(
  shieldCodeModeSelectCols,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const StatsSampleSchema = z
  .object({
    ...directTableAliasFields,
    sampleSize: DirectPositiveIntOptional.describe(
      "Number of rows to return (default: 20, max: 50)",
    ),
    size: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    n: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    count: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    limit: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    sample: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    maxRows: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    maxResults: DirectPositiveIntOptional.describe("Alias for sampleSize"),
    method: DirectSamplingMethodSchema.describe(
      "Sampling method: 'random' (default), 'systematic', 'stratified', 'bernoulli', or 'reservoir'",
    ),
    samplingMethod: DirectSamplingMethodSchema.describe("Alias for method"),
    sampleMethod: DirectSamplingMethodSchema.describe("Alias for method"),
    type: DirectSamplingMethodSchema.describe("Alias for method"),
    mode: DirectSamplingMethodSchema.describe("Alias for method"),
    strategy: DirectSamplingMethodSchema.describe("Alias for method"),
    algorithm: DirectSamplingMethodSchema.describe("Alias for method"),
    fraction: DirectSampleFractionSchema.describe(
      "Fraction of total rows to sample (0 < fraction <= 1)",
    ),
    ratio: DirectSampleFractionSchema.describe("Alias for fraction"),
    rate: DirectSampleFractionSchema.describe("Alias for fraction"),
    probability: DirectSampleFractionSchema.describe("Alias for fraction"),
    prob: DirectSampleFractionSchema.describe("Alias for fraction"),
    proportion: DirectSampleFractionSchema.describe("Alias for fraction"),
    percentage: DirectSamplePercentageSchema.describe(
      "Percentage of total rows to sample (0 < percentage <= 100)",
    ),
    percent: DirectSamplePercentageSchema.describe("Alias for percentage"),
    pct: DirectSamplePercentageSchema.describe("Alias for percentage"),
    strataColumn: DirectOptString.describe(
      "Column to group by for stratified sampling (required for method='stratified')",
    ),
    strata: DirectOptString.describe("Alias for strataColumn"),
    stratum: DirectOptString.describe("Alias for strataColumn"),
    stratifyBy: DirectOptString.describe("Alias for strataColumn"),
    groupBy: DirectOptString.describe("Alias for strataColumn"),
    groupByColumn: DirectOptString.describe("Alias for strataColumn"),
    groupColumn: DirectOptString.describe("Alias for strataColumn"),
    partitionBy: DirectOptString.describe("Alias for strataColumn"),
    partition: DirectOptString.describe("Alias for strataColumn"),
    partitionColumn: DirectOptString.describe("Alias for strataColumn"),
    strataCol: DirectOptString.describe("Alias for strataColumn"),
    column: DirectSampleColumnOrSelectAliasSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    col: DirectSampleColumnOrSelectAliasSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    columnName: DirectSampleColumnOrSelectAliasSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    field: DirectSampleColumnOrSelectAliasSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    targetColumn: DirectSampleColumnOrSelectAliasSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    seed: DirectSampleSeedSchema.describe(
      "Random seed for deterministic repeatability",
    ),
    randomSeed: DirectSampleSeedSchema.describe("Alias for seed"),
    rngSeed: DirectSampleSeedSchema.describe("Alias for seed"),
    selectColumns: DirectRowNumberSelectColsSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    columns: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    includeColumns: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    select: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    returnColumns: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    cols: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    fields: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    columnNames: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    selectColumn: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const StatsSampleDirectPostPreprocessSchema = StatsSampleSchema.extend({
  table: DirectWindowIdentifierSchema.describe("Table name"),
  method: z
    .preprocess(
      shieldDirectNullOrSymbol,
      SamplingMethodEnumSchema.optional().default("random"),
    )
    .describe(
      "Sampling method: 'random' (default), 'systematic', 'stratified', 'bernoulli', or 'reservoir'",
    ),
  strataColumn: z
    .preprocess(
      shieldDirectNullOrSymbol,
      DirectWindowIdentifierSchema.optional(),
    )
    .describe(
      "Column to group by for stratified sampling (required for method='stratified')",
    ),
  selectColumns: z
    .preprocess(
      shieldDirectArraySymbols,
      z.array(DirectWindowIdentifierSchema).min(1).optional(),
    )
    .describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
})
  .strict()
  .superRefine((data, ctx) => {
    rejectBlankDirectSelectColAliases(data, ctx);
    rejectBlankDirectSampleAliases(data, ctx);
  });

/** Direct MCP handler validation schema for `sqlite_stats_sample`. */
export const StatsSampleValidationSchema = buildValidatedPreprocessSchema(
  preprocessSampleDirectParams,
  INVALID_STATS_INPUT,
  StatsSampleDirectPostPreprocessSchema,
);

export const StatsSampleCodeModePostPreprocessSchema = StatsSampleSchema.extend({
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  sampleSize: z
    .preprocess(shieldCodeModeNumber, z.number().int().min(1).optional())
    .describe("Number of rows to return (default: 20, max: 50)"),
  method: z
    .preprocess(
      shieldCodeModeMethod,
      SamplingMethodEnumSchema.optional().default("random"),
    )
    .describe(
      "Sampling method: 'random' (default), 'systematic', 'stratified', 'bernoulli', or 'reservoir'",
    ),
  fraction: SampleFractionOptionalSchema.describe(
    "Fraction of total rows to sample (0 < fraction <= 1)",
  ),
  percentage: SamplePercentageOptionalSchema.describe(
    "Percentage of total rows to sample (0 < percentage <= 100)",
  ),
  strataColumn: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1).optional())
    .describe(
      "Column to group by for stratified sampling (required for method='stratified')",
    ),
  seed: SampleSeedOptionalSchema.describe(
    "Random seed for deterministic repeatability",
  ),
  selectColumns: SampleCodeModeSelectColsSchema.describe(
    "Columns to include in result (default: up to 10 non-long-content columns)",
  ),
  conditions: z
    .preprocess(shieldCodeModeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

export const StatsSamplePostPreprocessSchema =
  StatsSampleCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_stats_sample`. */
export const StatsSampleCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSampleInput,
    INVALID_STATS_INPUT,
    StatsSampleCodeModePostPreprocessSchema,
  );

export const StatsSampleOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    method: z.string().optional(),
    sampleSize: z.number().optional(),
    totalRows: z.number().optional(),
    fraction: z.number().optional(),
    percentage: z.number().optional(),
    strataColumn: z.string().optional(),
    seed: z.number().optional(),
    rows: z.array(StatsRowRecordSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type StatsSampleInput = z.infer<typeof StatsSampleValidationSchema>;
