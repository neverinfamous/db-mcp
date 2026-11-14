/**
 * Dual-Schema Contract & Output Schema for sqlite_stats_sample
 *
 * - `StatsSampleSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `StatsSampleValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   defaults (`method: "random"`), and rejecting non-plain JS objects.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unwrapSingleStatsValue } from "./basic-count-preprocess.js";
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import {
  SAMPLING_METHOD_MAP,
  coerceSampleColumnOrSelectAlias,
  coerceSamplingMethod,
  parseSelectColumnsString,
  preprocessSampleInput,
  preprocessSamplePreSplit,
  splitSampleDottedRef,
} from "./sample-preprocess.js";
import { statsTableAliasFields, statsWhereFields } from "./topn-and-distinct.js";
import {
  WindowPositiveIntOptionalSchema,
  WindowStringOptionalSchema,
  windowSelectColumnsAliasFields,
} from "./window-common-fields.js";

export {
  SAMPLING_METHOD_MAP,
  coerceSamplingMethod,
  parseSelectColumnsString,
  preprocessSampleInput,
  preprocessSamplePreSplit,
  preprocessSampleInput as resolveSampleAliases,
  splitSampleDottedRef,
};

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

const SamplingMethodEnumSchema = z.enum([
  "random",
  "systematic",
  "stratified",
  "bernoulli",
  "reservoir",
]);

const SampleMethodOptionalSchema = z.preprocess(
  coerceSamplingMethod,
  SamplingMethodEnumSchema.optional(),
);

const SampleFractionOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().gt(0).lte(1).optional(),
);

const SamplePercentageOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().gt(0).lte(100).optional(),
);

const SampleSeedOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().optional(),
);

const SampleColumnOrSelectAliasOptionalSchema = z.preprocess(
  coerceSampleColumnOrSelectAlias,
  z
    .union([z.string(), z.array(z.string().trim().min(1)).min(1)])
    .optional(),
);

export const StatsSampleSchema = z
  .object({
    ...statsTableAliasFields,
    sampleSize: WindowPositiveIntOptionalSchema.describe(
      "Number of rows to return (default: 20, max: 50)",
    ),
    size: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    n: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    count: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    limit: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    sample: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    maxRows: WindowPositiveIntOptionalSchema.describe("Alias for sampleSize"),
    maxResults: WindowPositiveIntOptionalSchema.describe(
      "Alias for sampleSize",
    ),
    method: SampleMethodOptionalSchema.describe(
      "Sampling method: 'random' (default), 'systematic', 'stratified', 'bernoulli', or 'reservoir'",
    ),
    samplingMethod: SampleMethodOptionalSchema.describe("Alias for method"),
    sampleMethod: SampleMethodOptionalSchema.describe("Alias for method"),
    type: SampleMethodOptionalSchema.describe("Alias for method"),
    mode: SampleMethodOptionalSchema.describe("Alias for method"),
    strategy: SampleMethodOptionalSchema.describe("Alias for method"),
    algorithm: SampleMethodOptionalSchema.describe("Alias for method"),
    fraction: SampleFractionOptionalSchema.describe(
      "Fraction of total rows to sample (0 < fraction <= 1)",
    ),
    ratio: SampleFractionOptionalSchema.describe("Alias for fraction"),
    rate: SampleFractionOptionalSchema.describe("Alias for fraction"),
    probability: SampleFractionOptionalSchema.describe("Alias for fraction"),
    prob: SampleFractionOptionalSchema.describe("Alias for fraction"),
    proportion: SampleFractionOptionalSchema.describe("Alias for fraction"),
    percentage: SamplePercentageOptionalSchema.describe(
      "Percentage of total rows to sample (0 < percentage <= 100)",
    ),
    percent: SamplePercentageOptionalSchema.describe("Alias for percentage"),
    pct: SamplePercentageOptionalSchema.describe("Alias for percentage"),
    strataColumn: WindowStringOptionalSchema.describe(
      "Column to group by for stratified sampling (required for method='stratified')",
    ),
    strata: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    stratum: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    stratifyBy: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    groupBy: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    groupByColumn: WindowStringOptionalSchema.describe(
      "Alias for strataColumn",
    ),
    groupColumn: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    partitionBy: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    partition: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    partitionColumn: WindowStringOptionalSchema.describe(
      "Alias for strataColumn",
    ),
    strataCol: WindowStringOptionalSchema.describe("Alias for strataColumn"),
    column: SampleColumnOrSelectAliasOptionalSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    col: SampleColumnOrSelectAliasOptionalSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    columnName: SampleColumnOrSelectAliasOptionalSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    field: SampleColumnOrSelectAliasOptionalSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    targetColumn: SampleColumnOrSelectAliasOptionalSchema.describe(
      "Alias for strataColumn (when stratified) or selectColumns",
    ),
    seed: SampleSeedOptionalSchema.describe(
      "Random seed for deterministic repeatability",
    ),
    randomSeed: SampleSeedOptionalSchema.describe("Alias for seed"),
    rngSeed: SampleSeedOptionalSchema.describe("Alias for seed"),
    ...windowSelectColumnsAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const StatsSamplePostPreprocessSchema = StatsSampleSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  method: z
    .preprocess(
      coerceSamplingMethod,
      SamplingMethodEnumSchema.optional().default("random"),
    )
    .describe(
      "Sampling method: 'random' (default), 'systematic', 'stratified', 'bernoulli', or 'reservoir'",
    ),
  strataColumn: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1).optional())
    .describe(
      "Column to group by for stratified sampling (required for method='stratified')",
    ),
}).strict();

export const StatsSampleValidationSchema = z.preprocess(
  preprocessSampleInput,
  StatsSamplePostPreprocessSchema,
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
