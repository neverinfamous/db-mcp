import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
} from "../../../../../utils/errors/index.js";
import { HypothesisSchema } from "../../../schemas/stats.js";
import { StatsHypothesisOutputSchema } from "../../../schemas/stats.js";
import { tDistPValue, chiSquarePValue } from "../math-helpers.js";
import { resolveAliases } from "../../../types.js";

function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
  return Math.pow(2, exp);
}

/**
 * Hypothesis testing (t-test, chi-square)
 */
export function createHypothesisTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_hypothesis",
    description:
      "Perform statistical hypothesis tests: one-sample t-test, two-sample t-test, or chi-square test.",
    group: "stats",
    inputSchema: HypothesisSchema,
    outputSchema: StatsHypothesisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Hypothesis Testing"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveStatWhereAliases(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            tbl: "table",
            columnName: "column",
            col: "column",
            field: "column",
            column1: "column",
            col1: "column",
            field1: "column",
            columnName1: "column",
            col2: "column2",
            field2: "column2",
            columnName2: "column2",
            group: "groupColumn",
            groupBy: "groupColumn",
            groupByColumn: "groupColumn",
            groupField: "groupColumn",
            mean: "expectedMean",
            mu: "expectedMean",
            populationMean: "expectedMean",
            targetMean: "expectedMean",
            test: "testType",
            type: "testType",
          }),
        );
        const input = HypothesisSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        const colsToValidate = [input.column];
        if (input.testType === "ttest_two" && input.column2) {
          colsToValidate.push(input.column2);
        } else if (input.testType === "chi_square" && input.groupColumn) {
          colsToValidate.push(input.groupColumn);
        }
        const resolvedCols = await validateColumnsExist(
          adapter,
          input.table,
          colsToValidate,
        );

        const safeTable = formatStatTable(input.table, tableCheck);
        const resolvedColumn = resolvedCols[0] ?? input.column;
        const safeColumn = quoteSingleIdentifier(resolvedColumn);

        const resolvedCol2 =
          input.testType === "ttest_two" && input.column2
            ? (resolvedCols[1] ?? input.column2)
            : undefined;
        const safeColumn2 = resolvedCol2
          ? quoteSingleIdentifier(resolvedCol2)
          : "";

        const resolvedGroup =
          input.testType === "chi_square" && input.groupColumn
            ? (resolvedCols[1] ?? input.groupColumn)
            : undefined;
        const safeGroupColumn = resolvedGroup
          ? quoteSingleIdentifier(resolvedGroup)
          : "";

        // Only validate numeric column for t-tests — chi-square operates on categorical data
        if (input.testType !== "chi_square") {
          await validateNumericColumn(adapter, input.table, resolvedColumn);
          if (input.testType === "ttest_two" && resolvedCol2) {
            await validateNumericColumn(adapter, input.table, resolvedCol2);
          }
        }

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );

        const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";

        if (input.testType === "ttest_one") {
          const expectedMean = input.expectedMean ?? 0;

          const statsResult = await adapter.executeReadQuery(
            `WITH data AS (
               SELECT CAST(${safeColumn} AS REAL) as val,
                      CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END as int_val
               FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}
             ),
             stats AS (
               SELECT COUNT(val) as n, AVG(val) as mean, MIN(val) as min_val, MAX(val) as max_val, MAX(ABS(val)) as max_abs,
                      CAST(MIN(int_val) AS TEXT) as int_min, CAST(MAX(int_val) AS TEXT) as int_max
               FROM data
             )
             SELECT stats.n, stats.mean, stats.min_val, stats.max_val, stats.max_abs, stats.int_min, stats.int_max,
                    SUM((data.val - stats.mean) * (data.val - stats.mean)) as sum_sq_diff
             FROM data CROSS JOIN stats`,
            [...whereParams],
          );

          const row0 = statsResult.rows?.[0];
          const n = Number(row0?.["n"] ?? 0);
          if (n < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const rawMinVal = row0?.["min_val"];
          const rawMaxVal = row0?.["max_val"];
          const hasMinMax =
            rawMinVal !== undefined &&
            rawMinVal !== null &&
            rawMaxVal !== undefined &&
            rawMaxVal !== null;
          const minVal = Number(rawMinVal ?? 0);
          const maxVal = Number(rawMaxVal ?? 0);
          const intMin =
            typeof row0?.["int_min"] === "string" &&
            /^-?\d+$/.test(row0["int_min"])
              ? row0["int_min"]
              : null;
          const intMax =
            typeof row0?.["int_max"] === "string" &&
            /^-?\d+$/.test(row0["int_max"])
              ? row0["int_max"]
              : null;

          if (
            hasMinMax &&
            minVal === maxVal &&
            (intMin === null || intMin === intMax)
          ) {
            throw new DbMcpError(
              `Cannot compute t-statistic: stdDev=0.0000, n=${n}. ` +
                `This may indicate zero variance, non-numeric data, or that column "${input.column}" does not exist.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const df = n - 1;
          const rawMaxAbs = row0?.["max_abs"];
          const maxAbs =
            rawMaxAbs !== undefined &&
            rawMaxAbs !== null &&
            Number.isFinite(Number(rawMaxAbs))
              ? Number(rawMaxAbs)
              : 0;
          const useIntShift =
            hasMinMax &&
            intMin !== null &&
            maxAbs >= 4503599627370496 &&
            maxAbs <= 9223372036854775808 &&
            (minVal >= 0 || maxVal < 0);
          let scale = computePowerOf2Scale(maxAbs);

          let mean: number;
          let stdDev: number;
          let tStatistic: number;

          if (useIntShift && intMin !== null) {
            const valExpr = `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${intMin}' AS INTEGER) AS REAL) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`;
            const intBase = Number(intMin);
            const shiftedStats = await adapter.executeReadQuery(
              `SELECT AVG(${valExpr}) as shifted_mean,
                      MAX(ABS(${valExpr})) as shifted_max_abs
               FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
              [...whereParams],
            );
            const sRow = shiftedStats.rows?.[0];
            const sMaxAbs = Number(sRow?.["shifted_max_abs"] ?? 0);
            scale = computePowerOf2Scale(sMaxAbs);
            const scaledMean = Number(sRow?.["shifted_mean"] ?? NaN) / scale;
            const ssFb = await adapter.executeReadQuery(
              `SELECT SUM(((${valExpr} / ?) - ?) * ((${valExpr} / ?) - ?)) as scaled_ss
               FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
              [scale, scaledMean, scale, scaledMean, ...whereParams],
            );
            const rawScaledSs = ssFb.rows?.[0]?.["scaled_ss"];
            if (
              rawScaledSs === null ||
              rawScaledSs === undefined ||
              !Number.isFinite(Number(rawScaledSs)) ||
              !Number.isFinite(scaledMean)
            ) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledVar = Math.max(0, Number(rawScaledSs) / df);
            const scaledStdDev = Math.sqrt(scaledVar);
            mean = intBase + scaledMean * scale;
            stdDev = scaledStdDev * scale;
            const scaledDenom = scaledStdDev / Math.sqrt(n);
            if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
                  `This may indicate zero variance, non-numeric data, or that column "${input.column}" does not exist.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            let shiftedExpected = expectedMean - intBase;
            if (Number.isInteger(expectedMean)) {
              try {
                shiftedExpected = Number(BigInt(expectedMean) - BigInt(intMin));
              } catch {
                /* fallback */
              }
            }
            const scaledExpected = shiftedExpected / scale;
            tStatistic = Number.isFinite(scaledExpected)
              ? (scaledMean - scaledExpected) / scaledDenom
              : (mean - expectedMean) / (stdDev / Math.sqrt(n));
          } else if (scale !== 1) {
            const rawMean = row0?.["mean"];
            let scaledMean: number;
            if (
              rawMean !== null &&
              rawMean !== undefined &&
              Number.isFinite(Number(rawMean))
            ) {
              scaledMean = Number(rawMean) / scale;
            } else {
              const meanFb = await adapter.executeReadQuery(
                `SELECT AVG(CAST(${safeColumn} AS REAL) / ?) as sm FROM ${safeTable}
                 WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
                [scale, ...whereParams],
              );
              scaledMean = Number(meanFb.rows?.[0]?.["sm"] ?? NaN);
            }
            const ssFb = await adapter.executeReadQuery(
              `SELECT SUM(((CAST(${safeColumn} AS REAL) / ?) - ?) * ((CAST(${safeColumn} AS REAL) / ?) - ?)) as scaled_ss
               FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
              [scale, scaledMean, scale, scaledMean, ...whereParams],
            );
            const rawScaledSs = ssFb.rows?.[0]?.["scaled_ss"];
            if (
              rawScaledSs === null ||
              rawScaledSs === undefined ||
              !Number.isFinite(Number(rawScaledSs)) ||
              !Number.isFinite(scaledMean)
            ) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledVar = Math.max(0, Number(rawScaledSs) / df);
            const scaledStdDev = Math.sqrt(scaledVar);
            mean = scaledMean * scale;
            stdDev = scaledStdDev * scale;
            if (!Number.isFinite(mean) || !Number.isFinite(stdDev)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledDenom = scaledStdDev / Math.sqrt(n);
            if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
                  `This may indicate zero variance, non-numeric data, or that column "${input.column}" does not exist.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledExpected = expectedMean / scale;
            tStatistic = Number.isFinite(scaledExpected)
              ? (scaledMean - scaledExpected) / scaledDenom
              : (mean - expectedMean) / (stdDev / Math.sqrt(n));
          } else {
            mean = Number(row0?.["mean"] ?? 0);
            const sumSqDiffVal = row0?.["sum_sq_diff"];
            if (sumSqDiffVal === null) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const sumSqDiff = Number(sumSqDiffVal ?? 0);
            const variance = sumSqDiff / df;
            stdDev = Math.sqrt(variance);

            if (!Number.isFinite(stdDev)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            const denom = stdDev / Math.sqrt(n);
            if (denom === 0 || !Number.isFinite(denom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
                  `This may indicate zero variance, non-numeric data, or that column "${input.column}" does not exist.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            tStatistic = (mean - expectedMean) / denom;
          }

          if (!Number.isFinite(tStatistic)) {
            throw new DbMcpError(
              `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
                `This may indicate zero variance, non-numeric data, or that column "${input.column}" does not exist.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const pValue = tDistPValue(tStatistic, df);

          return {
            success: true,
            testType: "ttest_one",
            statistic: tStatistic,
            pValue,
            degreesOfFreedom: df,
            significant: pValue < 0.05,
            details: {
              sampleMean: mean,
              sampleStdDev: stdDev,
              sampleSize: n,
              expectedMean,
            },
          };
        } else if (input.testType === "ttest_two") {
          if (!input.column2) {
            throw new DbMcpError(
              "column2 is required for two-sample t-test",
              "STATS_MISSING_COLUMN",
              ErrorCategory.VALIDATION,
            );
          }

          const statsResult = await adapter.executeReadQuery(
            `WITH data AS (
               SELECT
                 CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN CAST(${safeColumn} AS REAL) END as val1,
                 CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END as int_val1,
                 CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN CAST(${safeColumn2} AS REAL) END as val2,
                 CASE WHEN typeof(${safeColumn2}) = 'integer' THEN ${safeColumn2} END as int_val2
               FROM ${safeTable} WHERE 1=1${conditions}
             ),
             stats AS (
               SELECT
                 COUNT(val1) as n1, AVG(val1) as mean1, MIN(val1) as min1, MAX(val1) as max1, MAX(ABS(val1)) as max_abs1,
                 CAST(MIN(int_val1) AS TEXT) as int_min1, CAST(MAX(int_val1) AS TEXT) as int_max1,
                 COUNT(val2) as n2, AVG(val2) as mean2, MIN(val2) as min2, MAX(val2) as max2, MAX(ABS(val2)) as max_abs2,
                 CAST(MIN(int_val2) AS TEXT) as int_min2, CAST(MAX(int_val2) AS TEXT) as int_max2
               FROM data
             )
             SELECT
               stats.n1, stats.mean1, stats.min1, stats.max1, stats.max_abs1, stats.int_min1, stats.int_max1,
               SUM((data.val1 - stats.mean1) * (data.val1 - stats.mean1)) as sum_sq_diff1,
               stats.n2, stats.mean2, stats.min2, stats.max2, stats.max_abs2, stats.int_min2, stats.int_max2,
               SUM((data.val2 - stats.mean2) * (data.val2 - stats.mean2)) as sum_sq_diff2
             FROM data CROSS JOIN stats`,
            [...whereParams],
          );

          const row0 = statsResult.rows?.[0];
          const n1 = Number(row0?.["n1"] ?? 0);
          const n2 = Number(row0?.["n2"] ?? 0);

          if (n1 < 2 || n2 < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const rawMin1 = row0?.["min1"];
          const rawMax1 = row0?.["max1"];
          const hasMinMax1 =
            rawMin1 !== undefined &&
            rawMin1 !== null &&
            rawMax1 !== undefined &&
            rawMax1 !== null;
          const min1 = Number(rawMin1 ?? 0);
          const max1 = Number(rawMax1 ?? 0);
          const intMin1 =
            typeof row0?.["int_min1"] === "string" &&
            /^-?\d+$/.test(row0["int_min1"])
              ? row0["int_min1"]
              : null;
          const intMax1 =
            typeof row0?.["int_max1"] === "string" &&
            /^-?\d+$/.test(row0["int_max1"])
              ? row0["int_max1"]
              : null;

          const rawMin2 = row0?.["min2"];
          const rawMax2 = row0?.["max2"];
          const hasMinMax2 =
            rawMin2 !== undefined &&
            rawMin2 !== null &&
            rawMax2 !== undefined &&
            rawMax2 !== null;
          const min2 = Number(rawMin2 ?? 0);
          const max2 = Number(rawMax2 ?? 0);
          const intMin2 =
            typeof row0?.["int_min2"] === "string" &&
            /^-?\d+$/.test(row0["int_min2"])
              ? row0["int_min2"]
              : null;
          const intMax2 =
            typeof row0?.["int_max2"] === "string" &&
            /^-?\d+$/.test(row0["int_max2"])
              ? row0["int_max2"]
              : null;

          const isConst1 =
            hasMinMax1 &&
            min1 === max1 &&
            (intMin1 === null || intMin1 === intMax1);
          const isConst2 =
            hasMinMax2 &&
            min2 === max2 &&
            (intMin2 === null || intMin2 === intMax2);

          if (isConst1 && isConst2) {
            throw new DbMcpError(
              `Cannot compute t-statistic: var1=0.0000, var2=0.0000. ` +
                `This may indicate zero variance or non-numeric data.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const rawMaxAbs1 = row0?.["max_abs1"];
          const rawMaxAbs2 = row0?.["max_abs2"];
          const maxAbs1 =
            rawMaxAbs1 !== undefined &&
            rawMaxAbs1 !== null &&
            Number.isFinite(Number(rawMaxAbs1))
              ? Number(rawMaxAbs1)
              : 0;
          const maxAbs2 =
            rawMaxAbs2 !== undefined &&
            rawMaxAbs2 !== null &&
            Number.isFinite(Number(rawMaxAbs2))
              ? Number(rawMaxAbs2)
              : 0;
          const jointMaxAbs = Math.max(maxAbs1, maxAbs2);
          const useIntShift1 =
            hasMinMax1 &&
            intMin1 !== null &&
            maxAbs1 >= 4503599627370496 &&
            maxAbs1 <= 9223372036854775808 &&
            (min1 >= 0 || max1 < 0);
          const useIntShift2 =
            hasMinMax2 &&
            intMin2 !== null &&
            maxAbs2 >= 4503599627370496 &&
            maxAbs2 <= 9223372036854775808 &&
            (min2 >= 0 || max2 < 0);

          let scale = Number.isFinite(jointMaxAbs)
            ? computePowerOf2Scale(jointMaxAbs)
            : 1;

          let mean1: number;
          let mean2: number;
          let var1: number;
          let var2: number;
          let stdDev1: number | undefined;
          let stdDev2: number | undefined;
          let tStatistic: number;
          let df: number;

          if (
            (useIntShift1 && intMin1 !== null) ||
            (useIntShift2 && intMin2 !== null)
          ) {
            const baseStr1 = useIntShift1 && intMin1 !== null ? intMin1 : null;
            const baseStr2 = useIntShift2 && intMin2 !== null ? intMin2 : null;
            const intBase1 = baseStr1 !== null ? Number(baseStr1) : 0;
            const intBase2 = baseStr2 !== null ? Number(baseStr2) : 0;
            const baseDiff =
              baseStr1 !== null && baseStr2 !== null
                ? Number(BigInt(baseStr1) - BigInt(baseStr2))
                : intBase1 - intBase2;
            const val1Expr =
              baseStr1 !== null
                ? `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${baseStr1}' AS INTEGER) AS REAL) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${baseStr1}' AS INTEGER) AS REAL) END)`
                : `CAST(${safeColumn} AS REAL)`;
            const val2Expr =
              baseStr2 !== null
                ? `(CASE WHEN typeof(${safeColumn2}) = 'integer' THEN CAST(${safeColumn2} - CAST('${baseStr2}' AS INTEGER) AS REAL) ELSE CAST(${safeColumn2} AS REAL) - CAST(CAST('${baseStr2}' AS INTEGER) AS REAL) END)`
                : `CAST(${safeColumn2} AS REAL)`;

            const shiftedStats = await adapter.executeReadQuery(
              `SELECT
                 AVG(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ${val1Expr} END) as sm1,
                 MAX(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ABS(${val1Expr}) END) as s_max_abs1,
                 AVG(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ${val2Expr} END) as sm2,
                 MAX(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ABS(${val2Expr}) END) as s_max_abs2
               FROM ${safeTable} WHERE 1=1${conditions}`,
              [...whereParams],
            );
            const sRow = shiftedStats.rows?.[0];
            const sMaxAbs = Math.max(
              Number(sRow?.["s_max_abs1"] ?? 0),
              Number(sRow?.["s_max_abs2"] ?? 0),
            );
            scale = computePowerOf2Scale(sMaxAbs);
            const sm1 = isConst1
              ? baseStr1 !== null
                ? 0
                : min1 / scale
              : Number(sRow?.["sm1"] ?? NaN) / scale;
            const sm2 = isConst2
              ? baseStr2 !== null
                ? 0
                : min2 / scale
              : Number(sRow?.["sm2"] ?? NaN) / scale;

            const ssFb = await adapter.executeReadQuery(
              `WITH data AS (
                 SELECT
                   CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN (${val1Expr} / ?) END as u1,
                   CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN (${val2Expr} / ?) END as u2
                 FROM ${safeTable} WHERE 1=1${conditions}
               )
               SELECT
                 SUM((u1 - ?) * (u1 - ?)) as ss1,
                 SUM((u2 - ?) * (u2 - ?)) as ss2
               FROM data`,
              [scale, scale, ...whereParams, sm1, sm1, sm2, sm2],
            );
            const rawSs1 = isConst1 ? 0 : ssFb.rows?.[0]?.["ss1"];
            const rawSs2 = isConst2 ? 0 : ssFb.rows?.[0]?.["ss2"];
            if (
              rawSs1 === null ||
              rawSs1 === undefined ||
              rawSs2 === null ||
              rawSs2 === undefined ||
              !Number.isFinite(Number(rawSs1)) ||
              !Number.isFinite(Number(rawSs2)) ||
              !Number.isFinite(sm1) ||
              !Number.isFinite(sm2)
            ) {
              throw new DbMcpError(
                `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledVar1 = isConst1
              ? 0
              : Math.max(0, Number(rawSs1) / (n1 - 1));
            const scaledVar2 = isConst2
              ? 0
              : Math.max(0, Number(rawSs2) / (n2 - 1));
            mean1 = isConst1 ? min1 : intBase1 + sm1 * scale;
            mean2 = isConst2 ? min2 : intBase2 + sm2 * scale;
            stdDev1 = Math.sqrt(scaledVar1) * scale;
            stdDev2 = Math.sqrt(scaledVar2) * scale;
            var1 = scaledVar1 * scale * scale;
            var2 = scaledVar2 * scale * scale;
            const scaledDenom = Math.sqrt(scaledVar1 / n1 + scaledVar2 / n2);
            if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: var1=${scaledVar1.toFixed(4)}, var2=${scaledVar2.toFixed(4)}. ` +
                  `This may indicate zero variance or non-numeric data.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            tStatistic = (baseDiff / scale + (sm1 - sm2)) / scaledDenom;
            const dfNum = Math.pow(scaledVar1 / n1 + scaledVar2 / n2, 2);
            const dfDen =
              Math.pow(scaledVar1 / n1, 2) / (n1 - 1) +
              Math.pow(scaledVar2 / n2, 2) / (n2 - 1);
            df = Number.isFinite(dfNum / dfDen) ? dfNum / dfDen : n1 + n2 - 2;
          } else if (scale !== 1) {
            const rawM1 = row0?.["mean1"];
            const rawM2 = row0?.["mean2"];
            let sm1: number;
            let sm2: number;
            if (
              rawM1 !== null &&
              rawM1 !== undefined &&
              Number.isFinite(Number(rawM1)) &&
              rawM2 !== null &&
              rawM2 !== undefined &&
              Number.isFinite(Number(rawM2))
            ) {
              sm1 = isConst1 ? min1 / scale : Number(rawM1) / scale;
              sm2 = isConst2 ? min2 / scale : Number(rawM2) / scale;
            } else {
              const meanFb = await adapter.executeReadQuery(
                `SELECT
                   AVG(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN CAST(${safeColumn} AS REAL) / ? END) as sm1,
                   AVG(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN CAST(${safeColumn2} AS REAL) / ? END) as sm2
                 FROM ${safeTable} WHERE 1=1${conditions}`,
                [scale, scale, ...whereParams],
              );
              sm1 = isConst1
                ? min1 / scale
                : Number(meanFb.rows?.[0]?.["sm1"] ?? NaN);
              sm2 = isConst2
                ? min2 / scale
                : Number(meanFb.rows?.[0]?.["sm2"] ?? NaN);
            }

            const ssFb = await adapter.executeReadQuery(
              `WITH data AS (
                 SELECT
                   CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN (CAST(${safeColumn} AS REAL) / ?) END as u1,
                   CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN (CAST(${safeColumn2} AS REAL) / ?) END as u2
                 FROM ${safeTable} WHERE 1=1${conditions}
               )
               SELECT
                 SUM((u1 - ?) * (u1 - ?)) as ss1,
                 SUM((u2 - ?) * (u2 - ?)) as ss2
               FROM data`,
              [scale, scale, ...whereParams, sm1, sm1, sm2, sm2],
            );
            const rawSs1 = isConst1 ? 0 : ssFb.rows?.[0]?.["ss1"];
            const rawSs2 = isConst2 ? 0 : ssFb.rows?.[0]?.["ss2"];
            if (
              rawSs1 === null ||
              rawSs1 === undefined ||
              rawSs2 === null ||
              rawSs2 === undefined ||
              !Number.isFinite(Number(rawSs1)) ||
              !Number.isFinite(Number(rawSs2)) ||
              !Number.isFinite(sm1) ||
              !Number.isFinite(sm2)
            ) {
              throw new DbMcpError(
                `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            const scaledVar1 = isConst1
              ? 0
              : Math.max(0, Number(rawSs1) / (n1 - 1));
            const scaledVar2 = isConst2
              ? 0
              : Math.max(0, Number(rawSs2) / (n2 - 1));
            mean1 = isConst1 ? min1 : sm1 * scale;
            mean2 = isConst2 ? min2 : sm2 * scale;
            stdDev1 = Math.sqrt(scaledVar1) * scale;
            stdDev2 = Math.sqrt(scaledVar2) * scale;
            var1 = scaledVar1 * scale * scale;
            var2 = scaledVar2 * scale * scale;

            if (
              !Number.isFinite(mean1) ||
              !Number.isFinite(mean2) ||
              !Number.isFinite(stdDev1) ||
              !Number.isFinite(stdDev2)
            ) {
              throw new DbMcpError(
                `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            const scaledDenom = Math.sqrt(scaledVar1 / n1 + scaledVar2 / n2);
            if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: var1=${scaledVar1.toFixed(4)}, var2=${scaledVar2.toFixed(4)}. ` +
                  `This may indicate zero variance or non-numeric data.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }
            tStatistic = (sm1 - sm2) / scaledDenom;
            const dfNum = Math.pow(scaledVar1 / n1 + scaledVar2 / n2, 2);
            const dfDen =
              Math.pow(scaledVar1 / n1, 2) / (n1 - 1) +
              Math.pow(scaledVar2 / n2, 2) / (n2 - 1);
            df = Number.isFinite(dfNum / dfDen) ? dfNum / dfDen : n1 + n2 - 2;
          } else {
            mean1 = isConst1 ? min1 : Number(row0?.["mean1"] ?? 0);
            mean2 = isConst2 ? min2 : Number(row0?.["mean2"] ?? 0);
            const sumSqDiff1Val = isConst1 ? 0 : row0?.["sum_sq_diff1"];
            const sumSqDiff2Val = isConst2 ? 0 : row0?.["sum_sq_diff2"];

            if (sumSqDiff1Val === null || sumSqDiff2Val === null) {
              throw new DbMcpError(
                `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            const sumSqDiff1 = Number(sumSqDiff1Val ?? 0);
            const sumSqDiff2 = Number(sumSqDiff2Val ?? 0);

            var1 = isConst1 ? 0 : sumSqDiff1 / (n1 - 1);
            var2 = isConst2 ? 0 : sumSqDiff2 / (n2 - 1);

            if (!Number.isFinite(var1) || !Number.isFinite(var2)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                  `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            const denom = Math.sqrt(var1 / n1 + var2 / n2);
            if (denom === 0 || !Number.isFinite(denom)) {
              throw new DbMcpError(
                `Cannot compute t-statistic: var1=${var1.toFixed(4)}, var2=${var2.toFixed(4)}. ` +
                  `This may indicate zero variance or non-numeric data.`,
                "STATS_COMPUTATION_FAILED",
                ErrorCategory.VALIDATION,
              );
            }

            tStatistic = (mean1 - mean2) / denom;
            const dfNum = Math.pow(var1 / n1 + var2 / n2, 2);
            const dfDen =
              Math.pow(var1 / n1, 2) / (n1 - 1) +
              Math.pow(var2 / n2, 2) / (n2 - 1);
            df = Number.isFinite(dfNum / dfDen) ? dfNum / dfDen : n1 + n2 - 2;
          }

          if (!Number.isFinite(tStatistic)) {
            throw new DbMcpError(
              `Cannot compute t-statistic: var1=${Number.isFinite(var1) ? var1.toFixed(4) : "Inf"}, var2=${Number.isFinite(var2) ? var2.toFixed(4) : "Inf"}. ` +
                `This may indicate zero variance or non-numeric data.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const pValue = tDistPValue(tStatistic, df);

          return {
            success: true,
            testType: "ttest_two",
            statistic: tStatistic,
            pValue,
            degreesOfFreedom: df,
            significant: pValue < 0.05,
            details: {
              group1: {
                mean: mean1,
                variance: Number.isFinite(var1) ? var1 : null,
                ...(stdDev1 !== undefined &&
                (!Number.isFinite(var1) || (var1 === 0 && stdDev1 > 0))
                  ? { stdDev: stdDev1 }
                  : {}),
                n: n1,
              },
              group2: {
                mean: mean2,
                variance: Number.isFinite(var2) ? var2 : null,
                ...(stdDev2 !== undefined &&
                (!Number.isFinite(var2) || (var2 === 0 && stdDev2 > 0))
                  ? { stdDev: stdDev2 }
                  : {}),
                n: n2,
              },
            },
          };
        } else {
          // Chi-square test
          if (!input.groupColumn) {
            throw new DbMcpError(
              "groupColumn is required for chi-square test",
              "STATS_MISSING_COLUMN",
              ErrorCategory.VALIDATION,
            );
          }

          const freqResult = await adapter.executeReadQuery(
            `SELECT typeof(${safeColumn}) as t1,
                    CASE WHEN typeof(${safeColumn}) = 'blob' THEN hex(${safeColumn}) ELSE CAST(${safeColumn} AS TEXT) END as col1,
                    typeof(${safeGroupColumn}) as t2,
                    CASE WHEN typeof(${safeGroupColumn}) = 'blob' THEN hex(${safeGroupColumn}) ELSE CAST(${safeGroupColumn} AS TEXT) END as col2,
                    COUNT(*) as observed
             FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL AND ${safeGroupColumn} IS NOT NULL${conditions}
             GROUP BY typeof(${safeColumn}), ${safeColumn}, typeof(${safeGroupColumn}), ${safeGroupColumn}`,
            [...whereParams],
          );

          const rowTotals = new Map<string, number>();
          const colTotals = new Map<string, number>();
          const observedMap = new Map<string, number>();
          let grandTotal = 0;

          for (const row of freqResult.rows ?? []) {
            const t1 =
              typeof row["t1"] === "string" ? `${row["t1"]}:` : "";
            const t2 =
              typeof row["t2"] === "string" ? `${row["t2"]}:` : "";
            const col1 = `${t1}${String(row["col1"])}`;
            const col2 = `${t2}${String(row["col2"])}`;
            const observed = Number(row["observed"]);

            rowTotals.set(col1, (rowTotals.get(col1) ?? 0) + observed);
            colTotals.set(col2, (colTotals.get(col2) ?? 0) + observed);
            const cellKey = JSON.stringify([col1, col2]);
            observedMap.set(cellKey, (observedMap.get(cellKey) ?? 0) + observed);
            grandTotal += observed;
          }

          let chiSquare = 0;
          for (const col1 of rowTotals.keys()) {
            for (const col2 of colTotals.keys()) {
              const observed =
                observedMap.get(JSON.stringify([col1, col2])) ?? 0;
              const expected =
                ((rowTotals.get(col1) ?? 0) * (colTotals.get(col2) ?? 0)) /
                grandTotal;
              if (expected > 0) {
                chiSquare += Math.pow(observed - expected, 2) / expected;
              }
            }
          }

          const df = (rowTotals.size - 1) * (colTotals.size - 1);

          if (rowTotals.size < 2 || colTotals.size < 2) {
            throw new DbMcpError(
              `Insufficient categories for chi-square test: "${input.column}" has ${rowTotals.size} category(s), "${input.groupColumn}" has ${colTotals.size} category(s). Both columns must have at least 2 distinct values.`,
              "STATS_INSUFFICIENT_CATEGORIES",
              ErrorCategory.VALIDATION,
            );
          }

          if (!Number.isFinite(chiSquare)) {
            throw new DbMcpError(
              "Cannot compute chi-square statistic: calculation resulted in a non-finite value.",
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const pValue = chiSquarePValue(chiSquare, df);

          return {
            success: true,
            testType: "chi_square",
            statistic: chiSquare,
            pValue,
            degreesOfFreedom: df,
            significant: pValue < 0.05,
            details: {
              grandTotal,
              rowCategories: rowTotals.size,
              colCategories: colTotals.size,
            },
          };
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
