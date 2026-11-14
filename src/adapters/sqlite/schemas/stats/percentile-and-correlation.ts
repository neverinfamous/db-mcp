/**
 * Schemas for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Dual-schema architecture:
 * - `PercentileSchema` / `CorrelationSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess` or field-level `.default(...)`, preserving
 *   full MCP `tools/list` JSON Schema property exposure and `additionalProperties: false`
 *   without clobbering or stripping aliases during MCP SDK pre-handler parsing.
 * - `PercentileValidationSchema` / `CorrelationValidationSchema`: handler-side
 *   validation schemas resolving aliases, snake_case keys, tuple/Map/Set/TypedArray
 *   inputs, dotted `table.column` shorthands, defaults, and non-plain object rejection.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";
import {
  coerceCorrelationColumnsField,
  coercePercentilesOptional,
  coerceStatsNumber,
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  preprocessPercentileInput,
} from "./percentile-corr-preprocess.js";

export {
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  preprocessPercentileInput,
};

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

export const StatsCorrelationOutputSchema = z
  .object({
    success: z.boolean(),
    column1: z.string().optional(),
    column2: z.string().optional(),
    n: z.number().optional(),
    sampleSize: z.number().optional(),
    correlation: z.number().nullable().optional(),
    strength: z.string().optional(),
    direction: z.string().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const statsTableAliasFields = {
  table: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Table name"),
  tableName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  tbl: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  schema: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  database: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  db: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  alias: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
};

const statsWhereFields = {
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

const PercentileOptionalArraySchema = z.preprocess(
  coercePercentilesOptional,
  z
    .array(z.preprocess(coerceStatsNumber, z.number().min(0).max(100)))
    .min(1)
    .max(100)
    .optional(),
);

const percentileAliasFields = {
  percentiles: PercentileOptionalArraySchema.describe(
    "Percentiles to compute (0-100, default: [25, 50, 75])",
  ),
  percentile: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  p: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  pct: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  pcts: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  pts: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  q: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  quantile: PercentileOptionalArraySchema.describe("Alias for percentiles"),
  quantiles: PercentileOptionalArraySchema.describe("Alias for percentiles"),
};

const correlationCol1Fields = {
  column1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("First numeric column"),
  col1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  columnName1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  column1Name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  field1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  targetColumn1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  xColumn: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  xColumnName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  columnX: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  colX: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
  x: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column1"),
};

const correlationCol2Fields = {
  column2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Second numeric column"),
  col2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  columnName2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  column2Name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  field2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  targetColumn2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  yColumn: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  yColumnName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  columnY: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  colY: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
  y: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for column2"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const PercentileSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Numeric column"),
    columnName: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    col: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    field: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    valueColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    targetColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    ...percentileAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const PercentileValidationSchema = z.preprocess(
  preprocessPercentileInput,
  PercentileSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column"),
    percentiles: z
      .preprocess(
        coercePercentilesOptional,
        z
          .array(z.preprocess(coerceStatsNumber, z.number().min(0).max(100)))
          .min(1)
          .max(100)
          .optional()
          .default([25, 50, 75]),
      )
      .describe("Percentiles to compute (0-100, default: [25, 50, 75])"),
  }).strict(),
);

export const CorrelationSchema = z
  .object({
    ...statsTableAliasFields,
    ...correlationCol1Fields,
    ...correlationCol2Fields,
    columns: z
      .preprocess(coerceCorrelationColumnsField, z.array(z.string()).optional())
      .describe("Two-column tuple shorthand [column1, column2]"),
    cols: z
      .preprocess(coerceCorrelationColumnsField, z.array(z.string()).optional())
      .describe("Alias for columns"),
    ...statsWhereFields,
  })
  .strict();

export const CorrelationValidationSchema = z.preprocess(
  preprocessCorrelationInput,
  CorrelationSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column1: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("First numeric column"),
    column2: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Second numeric column"),
  }).strict(),
);

export type PercentileInput = z.infer<typeof PercentileValidationSchema>;
export type CorrelationInput = z.infer<typeof CorrelationValidationSchema>;
