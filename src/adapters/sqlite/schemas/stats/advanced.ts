import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

const applySchemaQualification = (obj: Record<string, unknown>): void => {
  const schemaCandidate =
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"];
  if (
    typeof schemaCandidate === "string" &&
    schemaCandidate.trim() !== "" &&
    typeof obj["table"] === "string" &&
    obj["table"].trim() !== ""
  ) {
    const parsedTbl = parseTableReference(obj["table"]);
    if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
      const cleanSchema = unquoteIdentifier(schemaCandidate.trim());
      const schemaPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema)
        ? cleanSchema
        : quoteSingleIdentifier(cleanSchema);
      const rawTbl = obj["table"].trim();
      const tblPart = rawTbl.startsWith(".")
        ? quoteSingleIdentifier(unquoteIdentifier(rawTbl))
        : rawTbl;
      obj["table"] = `${schemaPart}.${tblPart}`;
    }
  }
};

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_INT64_BIG = -9223372036854775808n;
const MAX_INT64_BIG = 9223372036854775807n;

const coerceDefaultValue = (val: unknown): unknown => {
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      return Number(val);
    }
    if (val >= MIN_INT64_BIG && val <= MAX_INT64_BIG) {
      return String(val);
    }
    return val;
  }
  return val;
};

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const coerceOptionalNumber = (val: unknown): unknown =>
  val === null ? undefined : coerceNumber(val);

const coerceExpectedMean = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? num : val;
  }
  return coerceNumber(val);
};

const appendOrderDirection = (orderBy: unknown, dir: unknown): unknown => {
  if (
    typeof orderBy !== "string" ||
    typeof dir !== "string" ||
    !/^(asc|desc)$/i.test(dir.trim())
  ) {
    return orderBy;
  }
  const trimmedOrder = orderBy.trim();
  if (trimmedOrder === "") return orderBy;
  const maskedOrder = trimmedOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    maskedOrder.includes(",") ||
    /\S+\s+(?:asc|desc)(?:\s+nulls\s+(?:first|last))?\s*$/i.test(maskedOrder)
  ) {
    return orderBy;
  }
  const upperDir = dir.trim().toUpperCase();
  return /\S+\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder)
    ? trimmedOrder.replace(/\s+(nulls\s+(?:first|last))\s*$/i, ` ${upperDir} $1`)
    : `${trimmedOrder} ${upperDir}`;
};

const OUTLIER_METHOD_MAP: Record<string, string> = {
  iqr: "iqr",
  interquartile: "iqr",
  interquartile_range: "iqr",
  zscore: "zscore",
  "z-score": "zscore",
  z_score: "zscore",
};

const coerceOutlierMethod = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (normalized === "") return undefined;
    return OUTLIER_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

const DEGREE_MAP: Record<string, number> = {
  linear: 1,
  quadratic: 2,
  polynomial_2: 2,
  poly2: 2,
  cubic: 3,
  polynomial_3: 3,
  poly3: 3,
};

const coerceDegree = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (normalized in DEGREE_MAP) {
      return DEGREE_MAP[normalized];
    }
  }
  return coerceOptionalNumber(val);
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

const nullOrBlankToUndefined = (v: unknown): unknown =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;

export const CorrelationSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column1: z.string().trim().min(1).describe("First numeric column"),
  column2: z.string().trim().min(1).describe("Second numeric column"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess((v) => (v === null ? undefined : v), z.string().optional())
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
    .preprocess((v) => (v === null ? undefined : v), z.string().optional())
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
  table: z.string().trim().min(1).describe("Table name"),
  xColumn: z.string().trim().min(1).describe("Independent variable column"),
  yColumn: z.string().trim().min(1).describe("Dependent variable column"),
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
    .preprocess((v) => (v === null ? undefined : v), z.string().optional())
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

const splitLastUnquotedDot = (
  raw: string,
): { table: string; column: string } | null => {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
};

const coerceTestType = (val: unknown): unknown => {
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
  if (Array.isArray(parsedCols) && parsedCols.length >= 1) {
    if (obj["column"] === undefined) obj["column"] = parsedCols[0];
    if (parsedCols.length >= 2) {
      if (coercedType === "chi_square") {
        if (obj["groupColumn"] === undefined) obj["groupColumn"] = parsedCols[1];
      } else {
        if (obj["column2"] === undefined) obj["column2"] = parsedCols[1];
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
    const splitCol = splitLastUnquotedDot(obj["column"]);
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

const SAMPLING_METHOD_MAP: Record<string, string> = {
  random: "random",
  random_sampling: "random",
  systematic: "systematic",
  systematic_sampling: "systematic",
  stratified: "stratified",
  stratified_sampling: "stratified",
  bernoulli: "bernoulli",
  bernoulli_sampling: "bernoulli",
  reservoir: "reservoir",
  reservoir_sampling: "reservoir",
};

const coerceSamplingMethod = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return SAMPLING_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

const parseSelectColumnsString = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through */
    }
  }
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (hasUnquotedComma) {
    const last = current.trim();
    if (last !== "") parts.push(last);
    return parts;
  }
  return [trimmed];
};

const resolveSampleAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["size"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["size"];
  if (obj["n"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["n"];
  if (obj["count"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["count"];
  if (obj["limit"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["limit"];
  if (obj["sample"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["sample"];
  if (obj["maxRows"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["maxRows"];
  if (obj["maxResults"] !== undefined && obj["sampleSize"] === undefined) obj["sampleSize"] = obj["maxResults"];
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["samplingMethod"] !== undefined && obj["method"] === undefined) obj["method"] = obj["samplingMethod"];
  if (obj["sampleMethod"] !== undefined && obj["method"] === undefined) obj["method"] = obj["sampleMethod"];
  if (obj["type"] !== undefined && obj["method"] === undefined) obj["method"] = obj["type"];
  if (obj["mode"] !== undefined && obj["method"] === undefined) obj["method"] = obj["mode"];
  if (obj["strategy"] !== undefined && obj["method"] === undefined) obj["method"] = obj["strategy"];
  if (obj["algorithm"] !== undefined && obj["method"] === undefined) obj["method"] = obj["algorithm"];
  if (obj["strata"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["strata"];
  if (obj["stratum"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["stratum"];
  if (obj["stratifyBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["stratifyBy"];
  if (obj["groupBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["groupColumn"];
  if (obj["partitionBy"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partitionBy"];
  if (obj["partition"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["partitionColumn"];
  if (obj["strataCol"] !== undefined && obj["strataColumn"] === undefined) obj["strataColumn"] = obj["strataCol"];
  for (const colKey of ["column", "col", "columnName", "field", "targetColumn"] as const) {
    if (obj[colKey] !== undefined) {
      if (
        typeof obj[colKey] === "string" &&
        obj["strataColumn"] === undefined &&
        (coerceSamplingMethod(obj["method"]) === "stratified" ||
          (!obj[colKey].includes(",") && !obj[colKey].includes("*")))
      ) {
        obj["strataColumn"] = obj[colKey];
      } else if (obj["selectColumns"] === undefined) {
        obj["selectColumns"] = obj[colKey];
      }
    }
  }
  if (
    (typeof obj["table"] === "number" ||
      typeof obj["table"] === "bigint" ||
      (typeof obj["table"] === "string" &&
        /^\s*\d+(?:\.\d+)?\s*$/.test(obj["table"]))) &&
    typeof obj["sampleSize"] === "string" &&
    !/^\s*\d+(?:\.\d+)?\s*$/.test(obj["sampleSize"])
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["sampleSize"];
    obj["sampleSize"] = tmp;
  }
  if (
    typeof obj["table"] === "string" &&
    typeof coerceSamplingMethod(obj["table"]) === "string" &&
    (coerceSamplingMethod(obj["table"]) as string) in SAMPLING_METHOD_MAP &&
    typeof obj["method"] === "string" &&
    !((coerceSamplingMethod(obj["method"]) as string) in SAMPLING_METHOD_MAP)
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["method"];
    obj["method"] = tmp;
  }
  const isMissingSampleTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlySampleTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if (
    (isMissingSampleTable || isSchemaOnlySampleTable) &&
    typeof obj["strataColumn"] === "string"
  ) {
    const splitStrata = splitLastUnquotedDot(obj["strataColumn"]);
    if (
      splitStrata !== null &&
      (!isSchemaOnlySampleTable ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitStrata.table.trim())))
    ) {
      if (isSchemaOnlySampleTable && obj["schema"] === undefined) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitStrata.table;
      obj["strataColumn"] = splitStrata.column;
    }
  }
  if (obj["ratio"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["ratio"];
  if (obj["rate"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["rate"];
  if (obj["probability"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["probability"];
  if (obj["prob"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["prob"];
  if (obj["proportion"] !== undefined && obj["fraction"] === undefined) obj["fraction"] = obj["proportion"];
  if (obj["percent"] !== undefined && obj["percentage"] === undefined) obj["percentage"] = obj["percent"];
  if (obj["pct"] !== undefined && obj["percentage"] === undefined) obj["percentage"] = obj["pct"];
  if (obj["randomSeed"] !== undefined && obj["seed"] === undefined) obj["seed"] = obj["randomSeed"];
  if (obj["rngSeed"] !== undefined && obj["seed"] === undefined) obj["seed"] = obj["rngSeed"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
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
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of [
    "sampleSize",
    "method",
    "fraction",
    "percentage",
    "strataColumn",
    "seed",
    "selectColumns",
    "whereClause",
    "conditions",
  ]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  applySchemaQualification(obj);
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
    .array(z.string().trim().min(1))
    .min(1)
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

const RANK_TYPE_MAP: Record<string, string> = {
  rank: "rank",
  dense_rank: "dense_rank",
  "dense-rank": "dense_rank",
  denserank: "dense_rank",
  dense: "dense_rank",
  percent_rank: "percent_rank",
  "percent-rank": "percent_rank",
  percentrank: "percent_rank",
  percent: "percent_rank",
  pct_rank: "percent_rank",
  pctrank: "percent_rank",
  "pct-rank": "percent_rank",
  pct: "percent_rank",
  cume_dist: "cume_dist",
  "cume-dist": "cume_dist",
  cumedist: "cume_dist",
  cume: "cume_dist",
  cumulative: "cume_dist",
  cumulative_dist: "cume_dist",
  "cumulative-dist": "cume_dist",
  cumulativedist: "cume_dist",
  cumulative_distribution: "cume_dist",
  "cumulative-distribution": "cume_dist",
  cumulativedistribution: "cume_dist",
};

const coerceRankType = (val: unknown): unknown => {
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    return RANK_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

const deriveTableFromOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["orderBy"] === "string") {
    const rawOrder = obj["orderBy"].trim();
    const maskedOrder = rawOrder.replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      (m) => "x".repeat(m.length),
    );
    const commaIdx = maskedOrder.indexOf(",");
    if (commaIdx === -1) {
      const splitOrder =
        splitLastUnquotedDot(rawOrder) ??
        splitLastUnquotedDot(unquoteIdentifier(rawOrder));
      if (
        splitOrder !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitOrder.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitOrder.table;
        obj["orderBy"] = splitOrder.column;
      }
    } else {
      const firstClause = rawOrder.slice(0, commaIdx).trim();
      const firstColOnly = firstClause.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const splitFirst =
        splitLastUnquotedDot(firstColOnly) ??
        splitLastUnquotedDot(unquoteIdentifier(firstColOnly));
      if (
        splitFirst !== null &&
        (!isSchemaOnlyTable ||
          !/^(?:main|temp)$/i.test(unquoteIdentifier(splitFirst.table.trim())))
      ) {
        if (isSchemaOnlyTable && obj["schema"] === undefined) {
          obj["schema"] = obj["table"];
        }
        obj["table"] = splitFirst.table;
      }
    }
  }
};

const deriveTableFromColumnOrOrderBy = (obj: Record<string, unknown>): void => {
  const isMissingTable =
    obj["table"] === undefined ||
    (typeof obj["table"] === "string" && obj["table"].trim() === "");
  const isSchemaOnlyTable =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()));
  if ((isMissingTable || isSchemaOnlyTable) && typeof obj["column"] === "string") {
    const splitCol =
      splitLastUnquotedDot(obj["column"]) ??
      splitLastUnquotedDot(unquoteIdentifier(obj["column"]));
    if (
      splitCol !== null &&
      (!isSchemaOnlyTable ||
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitCol.table.trim())))
    ) {
      if (isSchemaOnlyTable && obj["schema"] === undefined) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  }
  deriveTableFromOrderBy(obj);
};

const resolveWindowRowNumberAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["column"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["column"];
  if (obj["col"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["field"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["n"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["n"];
  if (obj["top"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["top"];
  if (obj["max"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["max"];
  if (obj["count"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["count"];
  if (obj["maxResults"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxResults"];
  if (obj["maxRows"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxRows"];
  if (obj["pageOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["pageOffset"];
  if (obj["skip"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["skip"];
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
  if (
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

const resolveWindowRankAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = resolveWindowRowNumberAliases(raw) as Record<string, unknown>;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  if (obj["rankColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["rankColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["type"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["type"];
  if (obj["method"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["method"];
  if (obj["function"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["function"];
  if (obj["rankFunction"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rankFunction"];
  if (obj["func"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["func"];
  if (obj["mode"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["mode"];
  if (obj["rank"] !== undefined && obj["rankType"] === undefined) obj["rankType"] = obj["rank"];
  if (obj["rankType"] === null) delete obj["rankType"];
  return obj;
};

const resolveWindowLagLeadAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["col"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName"];
  if (obj["targetColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["targetColumn"];
  if (obj["valueColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["valueColumn"];
  if (obj["field"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["operation"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["operation"];
  if (obj["type"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["type"];
  if (obj["method"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["method"];
  if (obj["function"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["function"];
  if (obj["func"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["func"];
  if (obj["mode"] !== undefined && obj["direction"] === undefined) obj["direction"] = obj["mode"];
  if (
    obj["dir"] !== undefined &&
    !(typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())) &&
    obj["direction"] === undefined
  ) {
    obj["direction"] = obj["dir"];
  }
  if (obj["lagOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["lagOffset"];
  if (obj["leadOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["leadOffset"];
  if (obj["step"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["step"];
  if (obj["shift"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["shift"];
  if (obj["default"] !== undefined && obj["defaultValue"] === undefined) obj["defaultValue"] = obj["default"];
  if (obj["fallback"] !== undefined && obj["defaultValue"] === undefined) obj["defaultValue"] = obj["fallback"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["n"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["n"];
  if (obj["top"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["top"];
  if (obj["max"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["max"];
  if (obj["count"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["count"];
  if (obj["maxResults"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxResults"];
  if (obj["maxRows"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxRows"];
  if (obj["skip"] !== undefined && obj["pageOffset"] === undefined) obj["pageOffset"] = obj["skip"];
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
  if (
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const orderDir =
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())
      ? obj["dir"]
      : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], orderDir);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["direction", "offset", "partitionBy", "selectColumns", "whereClause", "conditions", "limit", "pageOffset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

export const WindowRankSchema = z.preprocess(
  resolveWindowRankAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    rankType: z.preprocess(
      coerceRankType,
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
  }),
);

export const WindowLagLeadSchema = z.preprocess(
  resolveWindowLagLeadAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    direction: z.preprocess(
      (val) =>
        typeof val === "string"
          ? val
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : val,
      z.enum(["lag", "lead"]).optional().default("lag").describe("LAG (previous) or LEAD (next) row")
    ),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().default(1).describe("Number of rows to look back/ahead")),
    defaultValue: z.preprocess(
      coerceDefaultValue,
      z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().describe("Default value if no row exists"),
    ),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    pageOffset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip for pagination")),
  }),
);

const resolveNtileAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const copy = { ...(raw as Record<string, unknown>) };
  if (copy["numBuckets"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["numBuckets"];
  if (copy["tiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["tiles"];
  if (copy["bucketCount"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["bucketCount"];
  if (copy["ntiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["ntiles"];
  if (copy["quantiles"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["quantiles"];
  if (copy["groups"] !== undefined && copy["buckets"] === undefined) copy["buckets"] = copy["groups"];
  if (copy["n"] !== undefined && copy["buckets"] === undefined) {
    copy["buckets"] = copy["n"];
    delete copy["n"];
  }
  const isNumericTableVal =
    typeof copy["table"] === "number" ||
    typeof copy["table"] === "bigint" ||
    (typeof copy["table"] === "string" &&
      /^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["table"]));
  if (isNumericTableVal) {
    if (copy["buckets"] === undefined) {
      copy["buckets"] = copy["table"];
      delete copy["table"];
    } else if (
      typeof copy["buckets"] === "string" &&
      !/^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/.test(copy["buckets"])
    ) {
      const tmp = copy["table"];
      copy["table"] = copy["buckets"];
      copy["buckets"] = tmp;
    }
  }
  const obj = resolveWindowRowNumberAliases(copy) as Record<string, unknown>;
  if (obj["valueColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["targetColumn"];
  const dir = obj["direction"] ?? obj["orderDirection"] ?? obj["sortOrder"] ?? obj["dir"];
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  deriveTableFromOrderBy(obj);
  applySchemaQualification(obj);
  if (obj["buckets"] === null) obj["buckets"] = undefined;
  return obj;
};

export const WindowNtileSchema = z.preprocess(
  resolveNtileAliases,
  z.object({
  table: z.string().trim().min(1).describe("Table name"),
  buckets: z.preprocess(coerceNumber, z.number().int().min(1).describe("Number of buckets (e.g. 4 for quartiles)")),
  orderBy: z.string().trim().min(1).describe("ORDER BY clause (e.g., 'revenue DESC')"),
  partitionBy: z.string().trim().min(1).optional().describe("Optional PARTITION BY clause"),
  selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result (default: all non-blob columns)"),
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

export const WindowRowNumberSchema = z.preprocess(
  resolveWindowRowNumberAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines row number)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
  }),
);

const resolveWindowRunningTotalAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["tableName"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tableName"];
  if (obj["name"] !== undefined && obj["table"] === undefined) obj["table"] = obj["name"];
  if (obj["tbl"] !== undefined && obj["table"] === undefined) obj["table"] = obj["tbl"];
  if (obj["valueColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["valueColumn"];
  if (obj["targetColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["targetColumn"];
  if (obj["col"] !== undefined && obj["column"] === undefined) obj["column"] = obj["col"];
  if (obj["columnName"] !== undefined && obj["column"] === undefined) obj["column"] = obj["columnName"];
  if (obj["field"] !== undefined && obj["column"] === undefined) obj["column"] = obj["field"];
  if (obj["sumColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["sumColumn"];
  if (obj["totalColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["totalColumn"];
  if (obj["avgColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["avgColumn"];
  if (obj["averageColumn"] !== undefined && obj["column"] === undefined) obj["column"] = obj["averageColumn"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  if (obj["sort"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sort"];
  if (obj["sortBy"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortBy"];
  if (obj["orderColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["orderColumn"];
  if (obj["sortColumn"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["sortColumn"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["groupBy"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupBy"];
  if (obj["groupByColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupByColumn"];
  if (obj["groupColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["groupColumn"];
  if (obj["partitionColumn"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partitionColumn"];
  if (obj["columns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columns"];
  if (obj["select"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["select"];
  if (obj["returnColumns"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["returnColumns"];
  if (obj["cols"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["cols"];
  if (obj["fields"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["fields"];
  if (obj["columnNames"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["columnNames"];
  if (obj["selectColumn"] !== undefined && obj["selectColumns"] === undefined) obj["selectColumns"] = obj["selectColumn"];
  if (obj["n"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["n"];
  if (obj["top"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["top"];
  if (obj["max"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["max"];
  if (obj["count"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["count"];
  if (obj["maxResults"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxResults"];
  if (obj["maxRows"] !== undefined && obj["limit"] === undefined) obj["limit"] = obj["maxRows"];
  if (obj["pageOffset"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["pageOffset"];
  if (obj["skip"] !== undefined && obj["offset"] === undefined) obj["offset"] = obj["skip"];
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
  if (
    obj["orderBy"] instanceof Set ||
    Object.prototype.toString.call(obj["orderBy"]) === "[object Set]"
  ) {
    obj["orderBy"] = Array.from(obj["orderBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["orderBy"]) && obj["orderBy"].every((v) => typeof v === "string")) {
    obj["orderBy"] = obj["orderBy"].join(", ");
  }
  const dir =
    obj["direction"] ??
    obj["orderDirection"] ??
    obj["sortOrder"] ??
    (typeof obj["dir"] === "string" && /^(asc|desc)$/i.test(obj["dir"].trim())
      ? obj["dir"]
      : undefined);
  obj["orderBy"] = appendOrderDirection(obj["orderBy"], dir);
  if (
    obj["partitionBy"] instanceof Set ||
    Object.prototype.toString.call(obj["partitionBy"]) === "[object Set]"
  ) {
    obj["partitionBy"] = Array.from(obj["partitionBy"] as Iterable<unknown>);
  }
  if (Array.isArray(obj["partitionBy"]) && obj["partitionBy"].every((v) => typeof v === "string")) {
    obj["partitionBy"] = obj["partitionBy"].join(", ");
  }
  if (
    obj["selectColumns"] instanceof Set ||
    Object.prototype.toString.call(obj["selectColumns"]) === "[object Set]"
  ) {
    obj["selectColumns"] = Array.from(obj["selectColumns"] as Iterable<unknown>);
  }
  if (typeof obj["selectColumns"] === "string") {
    obj["selectColumns"] = parseSelectColumnsString(obj["selectColumns"]);
  }
  for (const k of ["partitionBy", "selectColumns", "whereClause", "conditions", "limit", "offset"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  deriveTableFromColumnOrOrderBy(obj);
  applySchemaQualification(obj);
  return obj;
};

const resolveWindowMovingAvgAliases = (raw: unknown): unknown => {
  const base = resolveWindowRunningTotalAliases(raw);
  if (typeof base !== "object" || base === null) return base;
  const obj = { ...(base as Record<string, unknown>) };
  if (obj["window"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["window"];
  if (obj["size"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["size"];
  if (obj["period"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["period"];
  if (obj["periods"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["periods"];
  if (obj["span"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["span"];
  if (obj["k"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["k"];
  if (obj["length"] !== undefined && obj["windowSize"] === undefined) obj["windowSize"] = obj["length"];
  if (obj["precedingRows"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["precedingRows"];
  if (obj["before"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["before"];
  if (obj["lookback"] !== undefined && obj["preceding"] === undefined) obj["preceding"] = obj["lookback"];
  if (obj["followingRows"] !== undefined && obj["following"] === undefined) obj["following"] = obj["followingRows"];
  if (obj["after"] !== undefined && obj["following"] === undefined) obj["following"] = obj["after"];
  if (obj["lookahead"] !== undefined && obj["following"] === undefined) obj["following"] = obj["lookahead"];
  for (const k of ["windowSize", "preceding", "following"]) {
    if (obj[k] === null) obj[k] = undefined;
  }
  return obj;
};

export const WindowRunningTotalSchema = z.preprocess(
  resolveWindowRunningTotalAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Numeric column to calculate running total"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (usually date/time)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
  }),
);

export const WindowMovingAvgSchema = z.preprocess(
  resolveWindowMovingAvgAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Numeric column to calculate moving average"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (usually date/time)"),
    windowSize: z.preprocess(coerceNumber, z.number().int().min(1).optional().default(7).describe("Number of rows for moving average window (including current row)")),
    preceding: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of preceding rows in the moving window")),
    following: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of following rows in the moving window")),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z.array(z.string().trim().min(1)).min(1).optional().describe("Columns to include in result"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z.string().optional().describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return")),
    offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Number of rows to skip")),
  }),
);

export type WindowRowNumberInput = z.infer<typeof WindowRowNumberSchema>;
export type WindowRunningTotalInput = z.infer<typeof WindowRunningTotalSchema>;
export type WindowMovingAvgInput = z.infer<typeof WindowMovingAvgSchema>;

