/**
 * Stats Inference Schemas (Correlation, Outlier, Regression, Hypothesis)
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  applySchemaQualification,
  coerceDegree,
  coerceExpectedMean,
  coerceOptionalNumber,
  coerceOutlierMethod,
  splitLastUnquotedDot,
} from "./helpers.js";
import { parseSelectColumnsString } from "./sample.js";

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
          rowid: z.union([z.number(), z.string()]).optional(),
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

const unwrapSingleValue = (v: unknown): unknown => {
  if (
    v instanceof Set ||
    Object.prototype.toString.call(v) === "[object Set]"
  ) {
    const arr = Array.from(v as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : v;
  }
  if (Array.isArray(v) && v.length === 1) {
    return v[0];
  }
  return v;
};

const nullToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ? undefined : unwrapped;
};

const nullOrBlankToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ||
    (typeof unwrapped === "string" &&
      unwrapped
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "")
    ? undefined
    : unwrapped;
};

export const CorrelationSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column1: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("First numeric column"),
  column2: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Second numeric column"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const OutlierSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Numeric column to analyze"),
  method: z.preprocess(
    coerceOutlierMethod,
    z.enum(["iqr", "zscore"]).optional().default("iqr").describe("Outlier detection method: 'iqr' or 'zscore'"),
  ),
  threshold: z.preprocess(
    coerceOptionalNumber,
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
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceOptionalNumber, z.number().int().min(1).max(1000).optional().default(100).describe("Maximum number of outlier records to retrieve from the database")),
  maxOutliers: z.preprocess(
    coerceOptionalNumber,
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
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  xColumn: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Independent variable column"),
  yColumn: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Dependent variable column"),
  degree: z.preprocess(
    coerceDegree,
    z.number().int().min(1).max(3).optional().default(1).describe("Polynomial degree (1=linear)"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

const TEST_TYPE_MAP: Record<string, string> = {
  "ttest_one": "ttest_one",
  "one_sample_t": "ttest_one",
  "one_sample": "ttest_one",
  "one_sample_ttest": "ttest_one",
  "one_sample_t_test": "ttest_one",
  "1_sample_ttest": "ttest_one",
  "t_test_one": "ttest_one",
  "ttest_1": "ttest_one",
  "ttest1": "ttest_one",
  "t_one": "ttest_one",
  "ttest": "ttest_one",
  "t_test": "ttest_one",
  "ttest_two": "ttest_two",
  "two_sample_t": "ttest_two",
  "two_sample": "ttest_two",
  "two_sample_ttest": "ttest_two",
  "two_sample_t_test": "ttest_two",
  "2_sample_ttest": "ttest_two",
  "t_test_two": "ttest_two",
  "ttest_2": "ttest_two",
  "ttest2": "ttest_two",
  "t_two": "ttest_two",
  "independent_ttest": "ttest_two",
  "unpaired_ttest": "ttest_two",
  "chi_square": "chi_square",
  "chi_squared": "chi_square",
  "chisquare": "chi_square",
  "chisquared": "chi_square",
  "chisq": "chi_square",
  "chi2": "chi_square",
};

const coerceTestType = (rawVal: unknown): unknown => {
  const val = unwrapSingleValue(rawVal);
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return TEST_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

const resolveHypothesisAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["test"] !== undefined && obj["testType"] === undefined) obj["testType"] = obj["test"];
  if (obj["type"] !== undefined && obj["testType"] === undefined) obj["testType"] = obj["type"];
  if (obj["columnName"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName"];
  if (obj["col"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col"];
  if (obj["field"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field"];
  if (obj["column1"] !== undefined && obj["column"] === undefined) obj["column"] = obj["column1"];
  if (obj["col1"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col1"];
  if (obj["field1"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field1"];
  if (obj["columnName1"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName1"];
  if (obj["col2"] !== undefined && obj["column2"] === undefined) obj["column2"] = obj["col2"];
  if (obj["field2"] !== undefined && obj["column2"] === undefined) obj["column2"] = obj["field2"];
  if (obj["columnName2"] !== undefined && obj["column2"] === undefined) obj["column2"] = obj["columnName2"];
  if (obj["group"] !== undefined && obj["groupColumn"] === undefined) obj["groupColumn"] = obj["group"];
  if (obj["groupBy"] !== undefined && obj["groupColumn"] === undefined) obj["groupColumn"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["groupColumn"] === undefined) obj["groupColumn"] = obj["groupByColumn"];
  if (obj["groupField"] !== undefined && obj["groupColumn"] === undefined) obj["groupColumn"] = obj["groupField"];
  if (obj["mean"] !== undefined && obj["expectedMean"] === undefined) obj["expectedMean"] = obj["mean"];
  if (obj["mu"] !== undefined && obj["expectedMean"] === undefined) obj["expectedMean"] = obj["mu"];
  if (obj["populationMean"] !== undefined && obj["expectedMean"] === undefined) obj["expectedMean"] = obj["populationMean"];
  if (obj["targetMean"] !== undefined && obj["expectedMean"] === undefined) obj["expectedMean"] = obj["targetMean"];
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["condition"];
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) obj["conditions"] = obj["filter"];
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  if (typeof obj["whereClause"] === "object" && obj["whereClause"] !== null) {
    if (obj["conditions"] === undefined) obj["conditions"] = obj["whereClause"];
    delete obj["whereClause"];
  }
  if (typeof obj["conditions"] === "string" && obj["whereClause"] === undefined) {
    try {
      const parsed = JSON.parse(obj["conditions"]) as unknown;
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        delete obj["conditions"];
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      delete obj["conditions"];
    }
  }
  const unpackedTbl =
    obj["table"] instanceof Set ||
    Object.prototype.toString.call(obj["table"]) === "[object Set]"
      ? Array.from(obj["table"] as Iterable<unknown>)
      : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      obj["schema"] = t1;
      obj["table"] = t0;
    } else {
      obj["schema"] = t0;
      obj["table"] = t1;
    }
  }
  for (const k of ["table", "testType", "column", "column2", "groupColumn", "schema", "database", "db", "alias"]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleValue(obj[k]);
  }
  if (obj["cols"] !== undefined && obj["columns"] === undefined) {
    obj["columns"] = obj["cols"];
  }
  if (
    obj["columns"] instanceof Set ||
    Object.prototype.toString.call(obj["columns"]) === "[object Set]"
  ) {
    obj["columns"] = Array.from(obj["columns"] as Iterable<unknown>);
  }
  const coercedType = coerceTestType(obj["testType"]);
  const parsedCols =
    typeof obj["columns"] === "string"
      ? parseSelectColumnsString(obj["columns"])
      : obj["columns"];
  const isMissingTbl =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  if (Array.isArray(parsedCols) && parsedCols.length >= 1) {
    if (isMissingTbl && parsedCols.length === 3 && parsedCols.every((c) => typeof c === "string")) {
      obj["table"] = parsedCols[0];
      if (obj["column"] === undefined) obj["column"] = parsedCols[1];
      if (coercedType === "chi_square") {
        if (obj["groupColumn"] === undefined) obj["groupColumn"] = parsedCols[2];
      } else {
        if (obj["column2"] === undefined) obj["column2"] = parsedCols[2];
      }
    } else if (
      isMissingTbl &&
      parsedCols.length === 2 &&
      coercedType === "ttest_one" &&
      typeof parsedCols[0] === "string" &&
      !parsedCols[0].includes(".") &&
      typeof parsedCols[1] === "string"
    ) {
      obj["table"] = parsedCols[0];
      if (obj["column"] === undefined) obj["column"] = parsedCols[1];
    } else {
      if (obj["column"] === undefined) obj["column"] = parsedCols[0];
      if (parsedCols.length >= 2) {
        if (coercedType === "chi_square") {
          if (obj["groupColumn"] === undefined) obj["groupColumn"] = parsedCols[1];
        } else {
          if (obj["column2"] === undefined) obj["column2"] = parsedCols[1];
        }
      }
    }
  }
  if (coercedType === "chi_square") {
    if (obj["groupColumn"] === undefined && obj["column2"] !== undefined) {
      obj["groupColumn"] = obj["column2"];
    }
  } else if (coercedType === "ttest_two") {
    if (obj["column2"] === undefined && obj["groupColumn"] !== undefined) {
      obj["column2"] = obj["groupColumn"];
    }
  }
  if (
    (obj["table"] === undefined ||
      (typeof obj["table"] === "string" && obj["table"].trim() === "")) &&
    typeof obj["column"] === "string"
  ) {
    const splitCol =
      splitLastUnquotedDot(obj["column"]) ??
      splitLastUnquotedDot(unquoteIdentifier(obj["column"]));
    if (splitCol !== null) {
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  }
  for (const k of ["column2", "groupColumn", "expectedMean", "whereClause", "conditions"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  applySchemaQualification(obj);
  return obj;
};

export const HypothesisSchema = z.preprocess(
  resolveHypothesisAliases,
  z.object({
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
      .trim()
      .optional()
      .describe("Second column for two-sample t-test"),
    groupColumn: z.string().trim().optional().describe("Group column for chi-square"),
    expectedMean: z.preprocess(
      coerceExpectedMean,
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
  }),
);

export type CorrelationInput = z.infer<typeof CorrelationSchema>;
export type OutlierInput = z.infer<typeof OutlierSchema>;
export type RegressionInput = z.infer<typeof RegressionSchema>;
export type HypothesisInput = z.infer<typeof HypothesisSchema>;
