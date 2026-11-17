/**
 * Stats Inference Schemas (Correlation, Outlier, Regression, Hypothesis)
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";
import {
  statsSingleColumnAliasFields,
  statsTableAliasFields,
  statsWhereFields,
} from "./topn-and-distinct.js";
import {
  coerceHypothesisColumnsField,
  coerceHypothesisExpectedMean,
  coerceHypothesisTestType,
  preprocessHypothesisInput,
  preprocessHypothesisPreSplit,
} from "./hypothesis-preprocess.js";

export { preprocessHypothesisInput, preprocessHypothesisPreSplit };

export {
  CorrelationSchema,
  CorrelationValidationSchema,
  CorrelationCodeModeValidationSchema,
  StatsCorrelationOutputSchema,
  preprocessCorrelationDirectParams,
  preprocessCorrelationCodeModeInput,
  preprocessCorrelationCodeModePreSplit,
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  type CorrelationInput,
} from "./percentile-and-correlation.js";

export {
  OutlierSchema,
  OutlierPostPreprocessSchema,
  OutlierValidationSchema,
  OutlierCodeModePostPreprocessSchema,
  OutlierCodeModeValidationSchema,
  RegressionSchema,
  RegressionPostPreprocessSchema,
  RegressionValidationSchema,
  RegressionCodeModePostPreprocessSchema,
  RegressionCodeModeValidationSchema,
  StatsOutliersOutputSchema,
  StatsRegressionOutputSchema,
  preprocessOutlierDirectParams,
  preprocessOutlierCodeModeInput,
  preprocessOutlierCodeModePreSplit,
  preprocessOutlierInput,
  preprocessOutlierPreSplit,
  preprocessRegressionDirectParams,
  preprocessRegressionCodeModeInput,
  preprocessRegressionCodeModePreSplit,
  preprocessRegressionInput,
  preprocessRegressionPreSplit,
  type OutlierInput,
  type RegressionInput,
} from "./outliers-and-regression.js";

export const StatsHypothesisOutputSchema = z
  .object({
    success: z.boolean(),
    testType: z.string().optional(),
    statistic: z.number().optional(),
    pValue: z.number().optional(),
    degreesOfFreedom: z.number().optional(),
    significant: z.boolean().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const HypothesisTestTypeOptionalSchema = z.preprocess(
  coerceHypothesisTestType,
  z.enum(["ttest_one", "ttest_two", "chi_square"]).optional(),
);

const HypothesisExpectedMeanOptionalSchema = z.preprocess(
  coerceHypothesisExpectedMean,
  z.number().optional(),
);

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const HypothesisSchema = z
  .object({
    ...statsTableAliasFields,
    testType: HypothesisTestTypeOptionalSchema.describe(
      "Test type: 'ttest_one', 'ttest_two', or 'chi_square'",
    ),
    test: HypothesisTestTypeOptionalSchema.describe("Alias for testType"),
    type: HypothesisTestTypeOptionalSchema.describe("Alias for testType"),
    ...statsSingleColumnAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Primary column for analysis"),
    column1: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    col1: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    field1: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    columnName1: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    column2: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Second numeric column for two-column ttest_two"),
    col2: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column2"),
    field2: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column2"),
    columnName2: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column2"),
    groupColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe(
        "Grouping column for chi_square or 2-group independent ttest_two",
      ),
    group: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupColumn"),
    groupBy: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupColumn"),
    groupByColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupColumn"),
    groupField: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupColumn"),
    columns: z
      .preprocess(coerceHypothesisColumnsField, z.array(z.string()).optional())
      .describe("Column tuple shorthand ([column1, column2] or [column, groupColumn])"),
    cols: z
      .preprocess(coerceHypothesisColumnsField, z.array(z.string()).optional())
      .describe("Alias for columns"),
    expectedMean: HypothesisExpectedMeanOptionalSchema.describe(
      "Expected population mean for ttest_one (default: 0)",
    ),
    mean: HypothesisExpectedMeanOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    mu: HypothesisExpectedMeanOptionalSchema.describe("Alias for expectedMean"),
    hypothesizedMean: HypothesisExpectedMeanOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    populationMean: HypothesisExpectedMeanOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    targetMean: HypothesisExpectedMeanOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    ...statsWhereFields,
  })
  .strict();

export const HypothesisPostPreprocessSchema = HypothesisSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  testType: z
    .preprocess(
      coerceHypothesisTestType,
      z.enum(["ttest_one", "ttest_two", "chi_square"]),
    )
    .describe("Test type: 'ttest_one', 'ttest_two', or 'chi_square'"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Primary column for analysis"),
  column2: z
    .preprocess(statsNullToUndefined, z.string().trim().min(1).optional())
    .describe("Second numeric column for two-column ttest_two"),
  groupColumn: z
    .preprocess(statsNullToUndefined, z.string().trim().min(1).optional())
    .describe(
      "Grouping column for chi_square or 2-group independent ttest_two",
    ),
}).strict();

export const HypothesisValidationSchema = z.preprocess(
  preprocessHypothesisInput,
  HypothesisPostPreprocessSchema,
);

export type HypothesisInput = z.infer<typeof HypothesisValidationSchema>;
