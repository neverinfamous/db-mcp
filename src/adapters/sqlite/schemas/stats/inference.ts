/**
 * Stats Inference Schemas (Correlation, Outlier, Regression, Hypothesis)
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
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  shieldArraySymbols,
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import {
  DirectOptString,
  directSingleColumnAliasFields,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import {
  DirectHypothesisNumberOptionalSchema,
  DirectHypothesisTestTypeOptionalSchema,
  preprocessHypothesisDirectBase,
  preprocessHypothesisDirectParams,
} from "./hypothesis-direct-preprocess.js";
import {
  coerceHypothesisColumnsField,
  coerceHypothesisExpectedMean,
  coerceHypothesisTestType,
  preprocessHypothesisInput,
  preprocessHypothesisPreSplit,
} from "./hypothesis-preprocess.js";

export {
  preprocessHypothesisDirectBase,
  preprocessHypothesisDirectParams,
  preprocessHypothesisInput,
  preprocessHypothesisPreSplit,
  preprocessHypothesisInput as preprocessHypothesisCodeModeInput,
  preprocessHypothesisPreSplit as preprocessHypothesisCodeModePreSplit,
};

export {
  CorrelationSchema,
  CorrelationDirectPostPreprocessSchema,
  CorrelationValidationSchema,
  CorrelationCodeModePostPreprocessSchema,
  CorrelationCodeModeValidationSchema,
  StatsCorrelationOutputSchema,
  preprocessCorrelationDirectBase,
  preprocessCorrelationDirectParams,
  preprocessCorrelationCodeModeInput,
  preprocessCorrelationCodeModePreSplit,
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  type CorrelationInput,
} from "./percentile-and-correlation.js";

export {
  OutlierSchema,
  OutlierDirectPostPreprocessSchema,
  OutlierPostPreprocessSchema,
  OutlierValidationSchema,
  OutlierCodeModePostPreprocessSchema,
  OutlierCodeModeValidationSchema,
  RegressionSchema,
  RegressionDirectPostPreprocessSchema,
  RegressionPostPreprocessSchema,
  RegressionValidationSchema,
  RegressionCodeModePostPreprocessSchema,
  RegressionCodeModeValidationSchema,
  StatsOutliersOutputSchema,
  StatsRegressionOutputSchema,
  preprocessOutlierDirectBase,
  preprocessOutlierDirectParams,
  preprocessOutlierCodeModeInput,
  preprocessOutlierCodeModePreSplit,
  preprocessOutlierInput,
  preprocessOutlierPreSplit,
  preprocessRegressionDirectBase,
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

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeOptString = (v: unknown): unknown =>
  shieldSymbol(statsNullToUndefined(v));

const shieldCodeModeTestType = (v: unknown): unknown =>
  shieldSymbol(coerceHypothesisTestType(v));

const shieldCodeModeColumns = (v: unknown): unknown =>
  shieldArraySymbols(coerceHypothesisColumnsField(v));

const shieldCodeModeExpectedMean = (v: unknown): unknown =>
  shieldSymbol(coerceHypothesisExpectedMean(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

const DirectHypothesisColumnsRawSchema = z.preprocess(
  shieldDirectArraySymbols,
  z.array(z.string()).optional(),
);

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const HypothesisSchema = z
  .object({
    ...directTableAliasFields,
    testType: DirectHypothesisTestTypeOptionalSchema.describe(
      "Test type: 'ttest_one', 'ttest_two', or 'chi_square'",
    ),
    test: DirectHypothesisTestTypeOptionalSchema.describe("Alias for testType"),
    type: DirectHypothesisTestTypeOptionalSchema.describe("Alias for testType"),
    ...directSingleColumnAliasFields,
    column: DirectOptString.describe("Primary column for analysis"),
    column1: DirectOptString.describe("Alias for column"),
    col1: DirectOptString.describe("Alias for column"),
    field1: DirectOptString.describe("Alias for column"),
    columnName1: DirectOptString.describe("Alias for column"),
    column2: DirectOptString.describe(
      "Second numeric column for two-column ttest_two",
    ),
    col2: DirectOptString.describe("Alias for column2"),
    field2: DirectOptString.describe("Alias for column2"),
    columnName2: DirectOptString.describe("Alias for column2"),
    groupColumn: DirectOptString.describe(
      "Grouping column for chi_square or 2-group independent ttest_two",
    ),
    group: DirectOptString.describe("Alias for groupColumn"),
    groupBy: DirectOptString.describe("Alias for groupColumn"),
    groupByColumn: DirectOptString.describe("Alias for groupColumn"),
    groupField: DirectOptString.describe("Alias for groupColumn"),
    columns: DirectHypothesisColumnsRawSchema.describe(
      "Column tuple shorthand ([column1, column2] or [column, groupColumn])",
    ),
    cols: DirectHypothesisColumnsRawSchema.describe("Alias for columns"),
    expectedMean: DirectHypothesisNumberOptionalSchema.describe(
      "Expected population mean for ttest_one (default: 0)",
    ),
    mean: DirectHypothesisNumberOptionalSchema.describe("Alias for expectedMean"),
    mu: DirectHypothesisNumberOptionalSchema.describe("Alias for expectedMean"),
    hypothesizedMean: DirectHypothesisNumberOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    populationMean: DirectHypothesisNumberOptionalSchema.describe(
      "Alias for expectedMean",
    ),
    targetMean: DirectHypothesisNumberOptionalSchema.describe(
      "Alias for expectedMean",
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

function applyHypothesisColumnValidation(
  data: {
    testType: "ttest_one" | "ttest_two" | "chi_square";
    column?: string | undefined;
    columns?: string[] | undefined;
    cols?: string[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  for (const [fieldName, arr] of [
    ["columns", data.columns],
    ["cols", data.cols],
  ] as const) {
    if (arr !== undefined) {
      if (data.testType === "ttest_one") {
        ctx.addIssue({
          code: "custom",
          path: [fieldName],
          message:
            "The 'columns' tuple shorthand is only supported for 'ttest_two' and 'chi_square'; use 'column' for 'ttest_one'",
        });
      } else if (arr.length !== 2) {
        ctx.addIssue({
          code: "custom",
          path: [fieldName],
          message: `'${fieldName}' must contain exactly 2 non-empty column names`,
        });
      }
    }
  }
  if (data.column === undefined && data.columns === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["column"],
      message: "Primary column ('column') is required",
    });
  }
}

const DirectHypothesisIdentifierSchema = z.preprocess(
  shieldSymbol,
  z
    .string()
    .trim()
    .min(1)
    .refine((v) => !isBlankIdentifierValue(v), "Identifier cannot be blank"),
);

export const HypothesisDirectPostPreprocessSchema = HypothesisSchema.extend({
  table: DirectHypothesisIdentifierSchema.describe("Table name"),
  testType: z
    .preprocess(shieldSymbol, z.enum(["ttest_one", "ttest_two", "chi_square"]))
    .describe("Test type: 'ttest_one', 'ttest_two', or 'chi_square'"),
  column: z
    .preprocess(
      shieldDirectNullOrSymbol,
      DirectHypothesisIdentifierSchema.optional(),
    )
    .describe("Primary column for analysis"),
  column2: z
    .preprocess(
      shieldDirectNullOrSymbol,
      DirectHypothesisIdentifierSchema.optional(),
    )
    .describe("Second numeric column for two-column ttest_two"),
  groupColumn: z
    .preprocess(
      shieldDirectNullOrSymbol,
      DirectHypothesisIdentifierSchema.optional(),
    )
    .describe(
      "Grouping column for chi_square or 2-group independent ttest_two",
    ),
  columns: z
    .preprocess(
      shieldDirectArraySymbols,
      z.array(DirectHypothesisIdentifierSchema).optional(),
    )
    .describe(
      "Column tuple shorthand ([column1, column2] or [column, groupColumn])",
    ),
  cols: z
    .preprocess(
      shieldDirectArraySymbols,
      z.array(DirectHypothesisIdentifierSchema).optional(),
    )
    .describe("Alias for columns"),
})
  .strict()
  .superRefine(applyHypothesisColumnValidation)
  .transform((data) => ({
    ...data,
    column: data.column ?? "",
  }));

/** Direct MCP handler validation schema for `sqlite_stats_hypothesis`. */
export const HypothesisValidationSchema = buildValidatedPreprocessSchema(
  preprocessHypothesisDirectParams,
  INVALID_STATS_INPUT,
  HypothesisDirectPostPreprocessSchema,
);

const HypothesisCodeModeBaseSchema = HypothesisSchema.extend({
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  testType: z
    .preprocess(
      shieldCodeModeTestType,
      z.enum(["ttest_one", "ttest_two", "chi_square"]),
    )
    .describe("Test type: 'ttest_one', 'ttest_two', or 'chi_square'"),
  column: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1).optional())
    .describe("Primary column for analysis"),
  column2: z
    .preprocess(shieldCodeModeOptString, z.string().trim().min(1).optional())
    .describe("Second numeric column for two-column ttest_two"),
  groupColumn: z
    .preprocess(shieldCodeModeOptString, z.string().trim().min(1).optional())
    .describe(
      "Grouping column for chi_square or 2-group independent ttest_two",
    ),
  columns: z
    .preprocess(
      shieldCodeModeColumns,
      z.array(z.string().trim().min(1)).optional(),
    )
    .describe(
      "Column tuple shorthand ([column1, column2] or [column, groupColumn])",
    ),
  expectedMean: z
    .preprocess(shieldCodeModeExpectedMean, z.number().optional())
    .describe("Expected population mean for ttest_one (default: 0)"),
  conditions: z
    .preprocess(shieldCodeModeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
})
  .strict()
  .superRefine(applyHypothesisColumnValidation)
  .transform((data) => ({
    ...data,
    column: data.column ?? "",
  }));

export const HypothesisCodeModePostPreprocessSchema =
  HypothesisCodeModeBaseSchema;

export const HypothesisPostPreprocessSchema =
  HypothesisCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_stats_hypothesis`. */
export const HypothesisCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessHypothesisInput,
    INVALID_STATS_INPUT,
    HypothesisCodeModePostPreprocessSchema,
  );

export type HypothesisInput = z.infer<typeof HypothesisValidationSchema>;
