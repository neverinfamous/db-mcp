import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : val;
  }
  return val;
};

const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown => {
    if (typeof val === "string") {
      const normalized = val.trim().toLowerCase();
      return allowed.includes(normalized) ? normalized : val;
    }
    return val;
  };

const OUTLIER_METHOD_MAP: Record<string, string> = {
  iqr: "iqr",
  interquartile: "iqr",
  zscore: "zscore",
  "z-score": "zscore",
  z_score: "zscore",
};

const coerceOutlierMethod = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    return OUTLIER_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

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
          rowid: z.number().optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
    totalOutliers: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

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

export const CorrelationSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  tableName: z.string().trim().min(1).optional().describe("Alias for table name"),
  column1: z.string().trim().min(1).describe("First numeric column"),
  column2: z.string().trim().min(1).describe("Second numeric column"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const OutlierSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column to analyze"),
  method: z.preprocess(
    coerceOutlierMethod,
    z.enum(["iqr", "zscore"]).optional().default("iqr").describe("Outlier detection method: 'iqr' or 'zscore'"),
  ),
  threshold: z.preprocess(
    coerceNumber,
    z
      .number()
      .positive()
      .optional()
      .describe(
        "IQR multiplier (default 1.5) or Z-score threshold (default 3)",
      ),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100).describe("Maximum number of outlier records to retrieve from the database")),
  maxOutliers: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .optional()
      .default(50)
      .describe(
        "Maximum number of outliers to return (default 50). Reduces payload size for large datasets.",
      ),
  ),
});

export const RegressionSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  xColumn: z.string().trim().min(1).describe("Independent variable column"),
  yColumn: z.string().trim().min(1).describe("Dependent variable column"),
  degree: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(3).optional().default(1).describe("Polynomial degree (1=linear)"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

const TEST_TYPE_MAP: Record<string, string> = {
  "ttest_one": "ttest_one",
  "one_sample_t": "ttest_one",
  "one_sample": "ttest_one",
  "ttest-one": "ttest_one",
  "ttest1": "ttest_one",
  "t_one": "ttest_one",
  "ttest_two": "ttest_two",
  "two_sample_t": "ttest_two",
  "two_sample": "ttest_two",
  "ttest-two": "ttest_two",
  "ttest2": "ttest_two",
  "t_two": "ttest_two",
  "chi_square": "chi_square",
  "chi_squared": "chi_square",
  "chisquare": "chi_square",
  "chisquared": "chi_square",
};

const coerceTestType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    return TEST_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

export const HypothesisSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  testType: z.preprocess(
    coerceTestType,
    z
      .enum(["ttest_one", "ttest_two", "chi_square"])
      .describe("Test type: 'ttest_one', 'ttest_two', or 'chi_square'"),
  ),
  column: z.string().trim().min(1).describe("Primary column for analysis"),
  column2: z
    .string()
    .optional()
    .describe("Second column for two-sample t-test"),
  groupColumn: z.string().optional().describe("Group column for chi-square"),
  expectedMean: z.preprocess(
    coerceNumber,
    z.number().optional().describe("Expected mean for one-sample t-test"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

const SAMPLING_METHOD_MAP: Record<string, string> = {
  random: "random",
  systematic: "systematic",
  stratified: "stratified",
  bernoulli: "bernoulli",
  reservoir: "reservoir",
};

const coerceSamplingMethod = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    return SAMPLING_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

const resolveSampleAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["size"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["size"];
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["samplingMethod"] !== undefined && obj["method"] === undefined) obj["method"] = obj["samplingMethod"];
  if (obj["strata"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["strata"];
  if (obj["stratum"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["stratum"];
  if (obj["ratio"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["ratio"];
  if (obj["percent"] !== undefined && obj["percentage"] === undefined) obj["percentage"] = obj["percent"];
  return obj;
};

export const StatsSampleSchema = z.preprocess(
  resolveSampleAliases,
  z.object({
  table: z.string().trim().min(1).describe("Table name"),
  sampleSize: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "Number of rows to return (default: 20, max: 50).",
      ),
  ),
  method: z.preprocess(
    coerceSamplingMethod,
    z
      .enum(["random", "systematic", "stratified", "bernoulli", "reservoir"])
      .optional()
      .default("random")
      .describe("Sampling method: 'random', 'systematic', 'stratified', 'bernoulli', or 'reservoir' (default: 'random')"),
  ),
  fraction: z.preprocess(
    coerceNumber,
    z
      .number()
      .gt(0)
      .lte(1)
      .optional()
      .describe("Fraction of total rows to sample (0 < fraction <= 1)."),
  ),
  percentage: z.preprocess(
    coerceNumber,
    z
      .number()
      .gt(0)
      .lte(100)
      .optional()
      .describe("Percentage of total rows to sample (0 < percentage <= 100)."),
  ),
  strataColumn: z.string().trim().min(1).optional().describe("Column to group by for stratified sampling (required for method='stratified')."),
  seed: z.preprocess(
    coerceNumber,
    z.number().optional().describe("Random seed for deterministic repeatability."),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result (default: all columns)"),
}));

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

export type CorrelationInput = z.infer<typeof CorrelationSchema>;

export type OutlierInput = z.infer<typeof OutlierSchema>;

export type RegressionInput = z.infer<typeof RegressionSchema>;

export type HypothesisInput = z.infer<typeof HypothesisSchema>;

export type StatsSampleInput = z.infer<typeof StatsSampleSchema>;

export const WindowRankSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result"),
  rankType: z.preprocess(
    coerceEnumValues(["rank", "dense_rank", "percent_rank", "cume_dist"]),
    z.enum(["rank", "dense_rank", "percent_rank", "cume_dist"]).optional().default("rank").describe("Rank function type")
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
});

export const WindowLagLeadSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  direction: z.preprocess(
    (val) => typeof val === "string" ? val.toLowerCase() : val,
    z.enum(["lag", "lead"]).optional().default("lag").describe("LAG (previous) or LEAD (next) row")
  ),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().default(1).describe("Number of rows to look back/ahead")),
  defaultValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().describe("Default value if no row exists"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  pageOffset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip for pagination")),
});

const resolveNtileAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["numBuckets"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["numBuckets"];
  if (obj["tiles"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["tiles"];
  if (obj["n"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["n"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  return obj;
};

export const WindowNtileSchema = z.preprocess(
  resolveNtileAliases,
  z.object({
  table: z.string().trim().min(1).describe("Table name"),
  buckets: z.preprocess(coerceNumber, z.number().int().min(1).describe("Number of buckets (e.g. 4 for quartiles)")),
  orderBy: z.string().trim().min(1).describe("ORDER BY clause (e.g., 'revenue DESC')"),
  partitionBy: z.string().trim().min(1).optional().describe("Optional PARTITION BY clause"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result (default: all non-blob columns)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
}));

export type WindowRankInput = z.infer<typeof WindowRankSchema>;
export type WindowLagLeadInput = z.infer<typeof WindowLagLeadSchema>;
export type WindowNtileInput = z.infer<typeof WindowNtileSchema>;

export const WindowRowNumberSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines row number)"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
});

export const WindowRunningTotalSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column to calculate running total"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by (usually date/time)"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
});

export const WindowMovingAvgSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column to calculate moving average"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by (usually date/time)"),
  windowSize: z.preprocess(coerceNumber, z.number().int().min(1).optional().default(7).describe("Number of rows for moving average window (including current row)")),
  preceding: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of preceding rows in the moving window")),
  following: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of following rows in the moving window")),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z.array(z.string()).optional().describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
});

export type WindowRowNumberInput = z.infer<typeof WindowRowNumberSchema>;
export type WindowRunningTotalInput = z.infer<typeof WindowRunningTotalSchema>;
export type WindowMovingAvgInput = z.infer<typeof WindowMovingAvgSchema>;
