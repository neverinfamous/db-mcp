/**
 * Schemas for sqlite_stats_outliers and sqlite_stats_regression
 *
 * Dual-schema architecture:
 * - `OutlierSchema` / `RegressionSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, field-level `.default(...)`, or Code Mode
 *   coercers, preserving full MCP `tools/list` JSON Schema property exposure
 *   and `additionalProperties: false` without clobbering aliases or accepting
 *   Code Mode coercions over direct MCP.
 * - `OutlierValidationSchema` / `RegressionValidationSchema`: Direct MCP
 *   handler-side validation schemas rejecting containers/non-plain/snake_case
 *   inputs and resolving documented aliases literally.
 * - `OutlierCodeModeValidationSchema` / `RegressionCodeModeValidationSchema`:
 *   Code Mode handler-side validation schemas resolving snake_case keys,
 *   tuple/Map/Set inputs, scalar/enum/CSV coercions, and dotted `table.column`
 *   shorthands.
 */

import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  isBlankIdentifierValue,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  CodeModeOptString,
  DirectLimitInt,
  DirectOptString,
  directSingleColumnAliasFields,
  directTableAliasFields,
  directWhereFields,
  statsSingleColumnAliasFields,
  statsTableAliasFields,
} from "./topn-and-distinct.js";
import {
  preprocessOutlierDirectBase,
  preprocessOutlierDirectParams,
  preprocessRegressionDirectBase,
  preprocessRegressionDirectParams,
} from "./outliers-reg-direct-preprocess.js";
import {
  coerceOutlierMethodStrict,
  coerceRegressionColumnsField,
  coerceRegressionDegree,
  coerceStatsNumber,
  preprocessOutlierCodeModeInput,
  preprocessOutlierCodeModePreSplit,
  preprocessRegressionCodeModeInput,
  preprocessRegressionCodeModePreSplit,
} from "./outliers-reg-preprocess.js";

export {
  preprocessOutlierCodeModeInput,
  preprocessOutlierCodeModePreSplit,
  preprocessOutlierDirectBase,
  preprocessOutlierDirectParams,
  preprocessOutlierCodeModeInput as preprocessOutlierInput,
  preprocessOutlierCodeModePreSplit as preprocessOutlierPreSplit,
  preprocessRegressionCodeModeInput,
  preprocessRegressionCodeModePreSplit,
  preprocessRegressionDirectBase,
  preprocessRegressionDirectParams,
  preprocessRegressionCodeModeInput as preprocessRegressionInput,
  preprocessRegressionCodeModePreSplit as preprocessRegressionPreSplit,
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

const DirectOutlierMethodOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["iqr", "zscore"]).optional(),
);
const DirectThresholdOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.number().positive().optional(),
);
const DirectMaxOutliersOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(1).max(500).optional(),
);
const DirectDegreeOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(1).max(3).optional(),
);
const DirectColumnsArraySchema = z.preprocess(
  statsDirectNullToUndefined,
  z.array(z.string()).optional(),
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

const directRegressionXColFields = {
  xColumn: DirectOptString.describe("Independent variable column"),
  x: DirectOptString.describe("Alias for xColumn"),
  col1: DirectOptString.describe("Alias for xColumn"),
  column1: DirectOptString.describe("Alias for xColumn"),
  independent: DirectOptString.describe("Alias for xColumn"),
  xColumnName: DirectOptString.describe("Alias for xColumn"),
  columnName1: DirectOptString.describe("Alias for xColumn"),
  column1Name: DirectOptString.describe("Alias for xColumn"),
  field1: DirectOptString.describe("Alias for xColumn"),
  targetColumn1: DirectOptString.describe("Alias for xColumn"),
  columnX: DirectOptString.describe("Alias for xColumn"),
  colX: DirectOptString.describe("Alias for xColumn"),
};

const directRegressionYColFields = {
  yColumn: DirectOptString.describe("Dependent variable column"),
  y: DirectOptString.describe("Alias for yColumn"),
  col2: DirectOptString.describe("Alias for yColumn"),
  column2: DirectOptString.describe("Alias for yColumn"),
  dependent: DirectOptString.describe("Alias for yColumn"),
  yColumnName: DirectOptString.describe("Alias for yColumn"),
  columnName2: DirectOptString.describe("Alias for yColumn"),
  column2Name: DirectOptString.describe("Alias for yColumn"),
  field2: DirectOptString.describe("Alias for yColumn"),
  targetColumn2: DirectOptString.describe("Alias for yColumn"),
  columnY: DirectOptString.describe("Alias for yColumn"),
  colY: DirectOptString.describe("Alias for yColumn"),
};

const codeModeRegressionXColAliasFields = {
  x: CodeModeOptString.describe("Alias for xColumn"),
  col1: CodeModeOptString.describe("Alias for xColumn"),
  column1: CodeModeOptString.describe("Alias for xColumn"),
  independent: CodeModeOptString.describe("Alias for xColumn"),
  xColumnName: CodeModeOptString.describe("Alias for xColumn"),
  columnName1: CodeModeOptString.describe("Alias for xColumn"),
  column1Name: CodeModeOptString.describe("Alias for xColumn"),
  field1: CodeModeOptString.describe("Alias for xColumn"),
  targetColumn1: CodeModeOptString.describe("Alias for xColumn"),
  columnX: CodeModeOptString.describe("Alias for xColumn"),
  colX: CodeModeOptString.describe("Alias for xColumn"),
};

const codeModeRegressionYColAliasFields = {
  y: CodeModeOptString.describe("Alias for yColumn"),
  col2: CodeModeOptString.describe("Alias for yColumn"),
  column2: CodeModeOptString.describe("Alias for yColumn"),
  dependent: CodeModeOptString.describe("Alias for yColumn"),
  yColumnName: CodeModeOptString.describe("Alias for yColumn"),
  columnName2: CodeModeOptString.describe("Alias for yColumn"),
  column2Name: CodeModeOptString.describe("Alias for yColumn"),
  field2: CodeModeOptString.describe("Alias for yColumn"),
  targetColumn2: CodeModeOptString.describe("Alias for yColumn"),
  columnY: CodeModeOptString.describe("Alias for yColumn"),
  colY: CodeModeOptString.describe("Alias for yColumn"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode
// coercers so MCP tools/list exposes all properties and additionalProperties: false.
export const OutlierSchema = z
  .object({
    ...directTableAliasFields,
    ...directSingleColumnAliasFields,
    column: DirectOptString.describe("Numeric column to analyze"),
    method: DirectOutlierMethodOptionalSchema.describe(
      "Outlier detection method: 'iqr' or 'zscore' (default: 'iqr')",
    ),
    threshold: DirectThresholdOptionalSchema.describe(
      "IQR multiplier (default: 1.5) or Z-score threshold (default: 3)",
    ),
    multiplier: DirectThresholdOptionalSchema.describe("Alias for threshold"),
    zThreshold: DirectThresholdOptionalSchema.describe("Alias for threshold"),
    iqrMultiplier: DirectThresholdOptionalSchema.describe(
      "Alias for threshold",
    ),
    limit: DirectLimitInt.describe(
      "Maximum number of outlier records to retrieve from the database (1-1000, default: 100)",
    ),
    maxOutliers: DirectMaxOutliersOptionalSchema.describe(
      "Maximum number of outliers to return (1-500, default: 50). Reduces payload size for large datasets.",
    ),
    max: DirectMaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    maxResults: DirectMaxOutliersOptionalSchema.describe(
      "Alias for maxOutliers",
    ),
    maxRows: DirectMaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    n: DirectMaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    top: DirectMaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    count: DirectMaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const OutlierDirectPostPreprocessSchema = OutlierSchema.extend({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column to analyze"),
  method: z
    .preprocess(
      statsDirectNullToUndefined,
      z.enum(["iqr", "zscore"]).optional().default("iqr"),
    )
    .describe("Outlier detection method: 'iqr' or 'zscore' (default: 'iqr')"),
  limit: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe(
      "Maximum number of outlier records to retrieve from the database (1-1000, default: 100)",
    ),
  maxOutliers: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(500).optional().default(50),
    )
    .describe(
      "Maximum number of outliers to return (1-500, default: 50). Reduces payload size for large datasets.",
    ),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_outliers`. */
export const OutlierValidationSchema = buildValidatedPreprocessSchema(
  preprocessOutlierDirectParams,
  INVALID_STATS_INPUT,
  OutlierDirectPostPreprocessSchema,
);

export const OutlierCodeModePostPreprocessSchema = OutlierSchema.extend({
  ...statsTableAliasFields,
  ...statsSingleColumnAliasFields,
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
  threshold: ThresholdOptionalSchema.describe(
    "IQR multiplier (default: 1.5) or Z-score threshold (default: 3)",
  ),
  multiplier: ThresholdOptionalSchema.describe("Alias for threshold"),
  zThreshold: ThresholdOptionalSchema.describe("Alias for threshold"),
  iqrMultiplier: ThresholdOptionalSchema.describe("Alias for threshold"),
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
  max: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  maxResults: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  maxRows: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  n: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  top: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  count: MaxOutliersOptionalSchema.describe("Alias for maxOutliers"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_outliers`. */
export const OutlierCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessOutlierCodeModeInput,
  INVALID_STATS_INPUT,
  OutlierCodeModePostPreprocessSchema,
);

export const OutlierPostPreprocessSchema = OutlierCodeModePostPreprocessSchema;

export const RegressionSchema = z
  .object({
    ...directTableAliasFields,
    ...directRegressionXColFields,
    ...directRegressionYColFields,
    columns: DirectColumnsArraySchema.describe(
      "Two-column tuple shorthand [xColumn, yColumn]",
    ),
    cols: DirectColumnsArraySchema.describe("Alias for columns"),
    degree: DirectDegreeOptionalSchema.describe(
      "Polynomial degree (1=linear, 2=quadratic, 3=cubic, default: 1)",
    ),
    order: DirectDegreeOptionalSchema.describe("Alias for degree"),
    polyDegree: DirectDegreeOptionalSchema.describe("Alias for degree"),
    polynomialDegree: DirectDegreeOptionalSchema.describe("Alias for degree"),
    type: DirectDegreeOptionalSchema.describe("Alias for degree"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

const DirectRegressionColumnItemSchema = z
  .string()
  .trim()
  .min(1)
  .refine((v) => !isBlankIdentifierValue(v), "Column name cannot be blank");

export const RegressionDirectPostPreprocessSchema = RegressionSchema.extend({
  table: z.string().trim().min(1).describe("Table name"),
  xColumn: z.string().trim().min(1).describe("Independent variable column"),
  yColumn: z.string().trim().min(1).describe("Dependent variable column"),
  columns: z
    .preprocess(
      statsDirectNullToUndefined,
      z.array(DirectRegressionColumnItemSchema).length(2).optional(),
    )
    .describe("Two-column tuple shorthand [xColumn, yColumn]"),
  cols: z
    .preprocess(
      statsDirectNullToUndefined,
      z.array(DirectRegressionColumnItemSchema).length(2).optional(),
    )
    .describe("Alias for columns"),
  degree: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(3).optional().default(1),
    )
    .describe(
      "Polynomial degree (1=linear, 2=quadratic, 3=cubic, default: 1)",
    ),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_regression`. */
export const RegressionValidationSchema = buildValidatedPreprocessSchema(
  preprocessRegressionDirectParams,
  INVALID_STATS_INPUT,
  RegressionDirectPostPreprocessSchema,
);

export const RegressionCodeModePostPreprocessSchema = RegressionSchema.extend({
  ...statsTableAliasFields,
  ...codeModeRegressionXColAliasFields,
  ...codeModeRegressionYColAliasFields,
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  xColumn: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Independent variable column"),
  yColumn: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Dependent variable column"),
  columns: z
    .preprocess(
      coerceRegressionColumnsField,
      z.array(z.string().trim().min(1)).length(2).optional(),
    )
    .describe("Two-column tuple shorthand [xColumn, yColumn]"),
  cols: z
    .preprocess(
      coerceRegressionColumnsField,
      z.array(z.string().trim().min(1)).length(2).optional(),
    )
    .describe("Alias for columns"),
  degree: z
    .preprocess(
      coerceRegressionDegree,
      z.number().int().min(1).max(3).optional().default(1),
    )
    .describe(
      "Polynomial degree (1=linear, 2=quadratic, 3=cubic, default: 1)",
    ),
  order: DegreeOptionalSchema.describe("Alias for degree"),
  polyDegree: DegreeOptionalSchema.describe("Alias for degree"),
  polynomialDegree: DegreeOptionalSchema.describe("Alias for degree"),
  type: DegreeOptionalSchema.describe("Alias for degree"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_regression`. */
export const RegressionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessRegressionCodeModeInput,
    INVALID_STATS_INPUT,
    RegressionCodeModePostPreprocessSchema,
  );

export const RegressionPostPreprocessSchema =
  RegressionCodeModePostPreprocessSchema;

export type OutlierInput = z.infer<typeof OutlierValidationSchema>;
export type RegressionInput = z.infer<typeof RegressionValidationSchema>;
