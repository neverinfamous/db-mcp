/**
 * Schemas for sqlite_stats_outliers and sqlite_stats_regression
 *
 * Dual-schema architecture:
 * - `OutlierSchema` / `RegressionSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, required fields, or field-level `.default(...)`,
 *   preserving full MCP `tools/list` JSON Schema property exposure and
 *   `additionalProperties: false` without clobbering or stripping aliases during
 *   MCP SDK pre-handler parsing.
 * - `OutlierValidationSchema` / `RegressionValidationSchema`: handler-side
 *   validation schemas resolving aliases, snake_case keys, tuple/Map/Set inputs,
 *   dotted `table.column` shorthands, defaults, and non-plain object rejection.
 */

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
  coerceOutlierMethodStrict,
  coerceRegressionColumnsField,
  coerceRegressionDegree,
  coerceStatsNumber,
  preprocessOutlierInput,
  preprocessOutlierPreSplit,
  preprocessRegressionInput,
  preprocessRegressionPreSplit,
} from "./outliers-reg-preprocess.js";

export {
  preprocessOutlierInput,
  preprocessOutlierPreSplit,
  preprocessRegressionInput,
  preprocessRegressionPreSplit,
};

export const StatsRegressionOutputSchema = z
  .object({
    success: z.boolean(),
    type: z.string().optional(),
    sampleSize: z.number().optional(),
    coefficients: z
      .object({
        intercept: z.number(),
        linear: z.number().optional(),
        quadratic: z.number().optional(),
        cubic: z.number().optional(),
      })
      .optional(),
    rSquared: z.number().optional(),
    equation: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsOutliersOutputSchema = z
  .object({
    success: z.boolean(),
    method: z.string().optional(),
    stats: z
      .object({
        mean: z.number().optional(),
        stdDev: z.number().optional(),
        q1: z.number().optional(),
        q3: z.number().optional(),
        iqr: z.number().optional(),
        lowerBound: z.number(),
        upperBound: z.number(),
      })
      .optional(),
    outlierCount: z.number().optional(),
    totalRows: z.number().optional(),
    outliers: z
      .array(
        z.object({
          value: z.number(),
          rowid: z.union([z.number(), z.string()]).optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
    totalOutliers: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const OutlierMethodOptionalSchema = z.preprocess(
  coerceOutlierMethodStrict,
  z.enum(["iqr", "zscore"]).optional(),
);

const ThresholdOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().positive().optional(),
);

const MaxOutliersOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(1).max(500).optional(),
);

const DegreeOptionalSchema = z.preprocess(
  coerceRegressionDegree,
  z.number().int().min(1).max(3).optional(),
);

const regressionXColFields = {
  xColumn: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Independent variable column"),
  x: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  col1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  column1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  independent: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  xColumnName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  columnName1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  column1Name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  field1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  targetColumn1: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  columnX: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
  colX: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for xColumn"),
};

const regressionYColFields = {
  yColumn: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Dependent variable column"),
  y: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  col2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  column2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  dependent: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  yColumnName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  columnName2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  column2Name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  field2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  targetColumn2: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  columnY: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
  colY: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for yColumn"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const OutlierSchema = z
  .object({
    ...statsTableAliasFields,
    ...statsSingleColumnAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Numeric column to analyze"),
    method: OutlierMethodOptionalSchema.describe(
      "Outlier detection method: 'iqr' or 'zscore' (default: 'iqr')",
    ),
    threshold: ThresholdOptionalSchema.describe(
      "IQR multiplier (default: 1.5) or Z-score threshold (default: 3)",
    ),
    multiplier: ThresholdOptionalSchema.describe("Alias for threshold"),
    zThreshold: ThresholdOptionalSchema.describe("Alias for threshold"),
    iqrMultiplier: ThresholdOptionalSchema.describe("Alias for threshold"),
    limit: LimitIntOptionalSchema.describe(
      "Maximum number of outlier records to retrieve from the database (1-1000, default: 100)",
    ),
    maxOutliers: MaxOutliersOptionalSchema.describe(
      "Maximum number of outliers to return (1-500, default: 50). Reduces payload size for large datasets.",
    ),
    max: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    maxResults: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    maxRows: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    n: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    top: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    count: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    ...statsWhereFields,
  })
  .strict();

export const OutlierPostPreprocessSchema = OutlierSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Numeric column to analyze"),
  method: z
    .preprocess(
      coerceOutlierMethodStrict,
      z.enum(["iqr", "zscore"]).optional().default("iqr"),
    )
    .describe("Outlier detection method: 'iqr' or 'zscore' (default: 'iqr')"),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe(
      "Maximum number of outlier records to retrieve from the database (1-1000, default: 100)",
    ),
  maxOutliers: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(500).optional().default(50),
    )
    .describe(
      "Maximum number of outliers to return (1-500, default: 50). Reduces payload size for large datasets.",
    ),
}).strict();

export const OutlierValidationSchema = z.preprocess(
  preprocessOutlierInput,
  OutlierPostPreprocessSchema,
);

export const RegressionSchema = z
  .object({
    ...statsTableAliasFields,
    ...regressionXColFields,
    ...regressionYColFields,
    columns: z
      .preprocess(coerceRegressionColumnsField, z.array(z.string()).optional())
      .describe("Two-column tuple shorthand [xColumn, yColumn]"),
    cols: z
      .preprocess(coerceRegressionColumnsField, z.array(z.string()).optional())
      .describe("Alias for columns"),
    degree: DegreeOptionalSchema.describe(
      "Polynomial degree (1=linear, 2=quadratic, 3=cubic, default: 1)",
    ),
    order: DegreeOptionalSchema.describe("Alias for degree"),
    polyDegree: DegreeOptionalSchema.describe("Alias for degree"),
    polynomialDegree: DegreeOptionalSchema.describe("Alias for degree"),
    type: DegreeOptionalSchema.describe("Alias for degree"),
    ...statsWhereFields,
  })
  .strict();

export const RegressionPostPreprocessSchema = RegressionSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  xColumn: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Independent variable column"),
  yColumn: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Dependent variable column"),
  degree: z
    .preprocess(
      coerceRegressionDegree,
      z.number().int().min(1).max(3).optional().default(1),
    )
    .describe("Polynomial degree (1=linear, 2=quadratic, 3=cubic, default: 1)"),
}).strict();

export const RegressionValidationSchema = z.preprocess(
  preprocessRegressionInput,
  RegressionPostPreprocessSchema,
);

export type OutlierInput = z.infer<typeof OutlierValidationSchema>;
export type RegressionInput = z.infer<typeof RegressionValidationSchema>;
