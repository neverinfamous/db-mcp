import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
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
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          columnName: "column",
          col: "column",
          column1: "column",
          col1: "column",
          columnName1: "column",
          col2: "column2",
          columnName2: "column2",
          group: "groupColumn",
          groupBy: "groupColumn",
          groupByColumn: "groupColumn",
          mean: "expectedMean",
          mu: "expectedMean",
          populationMean: "expectedMean",
          targetMean: "expectedMean",
          test: "testType",
          type: "testType",
        });
        const input = HypothesisSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        const colsToValidate = [input.column];
        if (input.testType === "ttest_two" && input.column2) {
          colsToValidate.push(input.column2);
        } else if (input.testType === "chi_square" && input.groupColumn) {
          colsToValidate.push(input.groupColumn);
        }
        await validateColumnsExist(adapter, input.table, colsToValidate);

        const safeTable = formatStatTable(input.table, tableCheck);

        const colParsed = parseTableReference(input.column);
        const safeColumn =
          colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
            ? quoteSingleIdentifier(colParsed.table)
            : quoteSingleIdentifier(unquoteIdentifier(input.column));

        const inputCol2 = input.column2;
        const col2Parsed = inputCol2 ? parseTableReference(inputCol2) : undefined;
        const safeColumn2 =
          inputCol2 && col2Parsed
            ? col2Parsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
              ? quoteSingleIdentifier(col2Parsed.table)
              : quoteSingleIdentifier(unquoteIdentifier(inputCol2))
            : "";

        const inputGroupCol = input.groupColumn;
        const groupColParsed = inputGroupCol
          ? parseTableReference(inputGroupCol)
          : undefined;
        const safeGroupColumn =
          inputGroupCol && groupColParsed
            ? groupColParsed.schema?.toLowerCase() ===
              tableCheck.table.toLowerCase()
              ? quoteSingleIdentifier(groupColParsed.table)
              : quoteSingleIdentifier(unquoteIdentifier(inputGroupCol))
            : "";

        // Only validate numeric column for t-tests — chi-square operates on categorical data
        if (input.testType !== "chi_square") {
          await validateNumericColumn(adapter, input.table, input.column);
          if (input.testType === "ttest_two" && input.column2) {
            await validateNumericColumn(adapter, input.table, input.column2);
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
               SELECT CAST(${safeColumn} AS REAL) as val FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}
             ),
             stats AS (
               SELECT COUNT(val) as n, AVG(val) as mean, MAX(ABS(val)) as max_abs FROM data
             )
             SELECT stats.n, stats.mean, stats.max_abs,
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

          const df = n - 1;
          const rawMaxAbs = row0?.["max_abs"];
          const scale =
            rawMaxAbs !== undefined &&
            rawMaxAbs !== null &&
            Number.isFinite(Number(rawMaxAbs))
              ? computePowerOf2Scale(Number(rawMaxAbs))
              : 1;

          let mean: number;
          let stdDev: number;
          let tStatistic: number;

          if (scale !== 1) {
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
                 CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN CAST(${safeColumn2} AS REAL) END as val2
               FROM ${safeTable} WHERE 1=1${conditions}
             ),
             stats AS (
               SELECT
                 COUNT(val1) as n1, AVG(val1) as mean1, MAX(ABS(val1)) as max_abs1,
                 COUNT(val2) as n2, AVG(val2) as mean2, MAX(ABS(val2)) as max_abs2
               FROM data
             )
             SELECT
               stats.n1, stats.mean1, stats.max_abs1,
               SUM((data.val1 - stats.mean1) * (data.val1 - stats.mean1)) as sum_sq_diff1,
               stats.n2, stats.mean2, stats.max_abs2,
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

          const rawMaxAbs1 = row0?.["max_abs1"];
          const rawMaxAbs2 = row0?.["max_abs2"];
          const jointMaxAbs = Math.max(
            rawMaxAbs1 !== undefined && rawMaxAbs1 !== null
              ? Number(rawMaxAbs1)
              : 0,
            rawMaxAbs2 !== undefined && rawMaxAbs2 !== null
              ? Number(rawMaxAbs2)
              : 0,
          );
          const scale = Number.isFinite(jointMaxAbs)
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

          if (scale !== 1) {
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
              sm1 = Number(rawM1) / scale;
              sm2 = Number(rawM2) / scale;
            } else {
              const meanFb = await adapter.executeReadQuery(
                `SELECT
                   AVG(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN CAST(${safeColumn} AS REAL) / ? END) as sm1,
                   AVG(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN CAST(${safeColumn2} AS REAL) / ? END) as sm2
                 FROM ${safeTable} WHERE 1=1${conditions}`,
                [scale, scale, ...whereParams],
              );
              sm1 = Number(meanFb.rows?.[0]?.["sm1"] ?? NaN);
              sm2 = Number(meanFb.rows?.[0]?.["sm2"] ?? NaN);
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
            const rawSs1 = ssFb.rows?.[0]?.["ss1"];
            const rawSs2 = ssFb.rows?.[0]?.["ss2"];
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
            const scaledVar1 = Math.max(0, Number(rawSs1) / (n1 - 1));
            const scaledVar2 = Math.max(0, Number(rawSs2) / (n2 - 1));
            mean1 = sm1 * scale;
            mean2 = sm2 * scale;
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
            mean1 = Number(row0?.["mean1"] ?? 0);
            mean2 = Number(row0?.["mean2"] ?? 0);
            const sumSqDiff1Val = row0?.["sum_sq_diff1"];
            const sumSqDiff2Val = row0?.["sum_sq_diff2"];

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

            var1 = sumSqDiff1 / (n1 - 1);
            var2 = sumSqDiff2 / (n2 - 1);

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
                ...(stdDev1 !== undefined && !Number.isFinite(var1)
                  ? { stdDev: stdDev1 }
                  : {}),
                n: n1,
              },
              group2: {
                mean: mean2,
                variance: Number.isFinite(var2) ? var2 : null,
                ...(stdDev2 !== undefined && !Number.isFinite(var2)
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
            `SELECT ${safeColumn} as col1, ${safeGroupColumn} as col2, COUNT(*) as observed
             FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL AND ${safeGroupColumn} IS NOT NULL${conditions}
             GROUP BY ${safeColumn}, ${safeGroupColumn}`,
            [...whereParams],
          );

          const rowTotals = new Map<string, number>();
          const colTotals = new Map<string, number>();
          const observedMap = new Map<string, number>();
          let grandTotal = 0;

          for (const row of freqResult.rows ?? []) {
            const col1 = String(row["col1"]);
            const col2 = String(row["col2"]);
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
