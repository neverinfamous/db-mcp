import { buildWhereClause, getWhereClause } from "../../../../../utils/where-clause.js";
import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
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
          columnName: "column",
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

        const safeTable = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const safeColumn = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(input.column));

        const inputCol2 = input.column2;
        const col2Parsed = inputCol2 ? parseTableReference(inputCol2) : undefined;
        const safeColumn2 = inputCol2 && col2Parsed
          ? (col2Parsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
              ? quoteSingleIdentifier(col2Parsed.table)
              : quoteSingleIdentifier(unquoteIdentifier(inputCol2)))
          : "";

        const inputGroupCol = input.groupColumn;
        const groupColParsed = inputGroupCol ? parseTableReference(inputGroupCol) : undefined;
        const safeGroupColumn = inputGroupCol && groupColParsed
          ? (groupColParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
              ? quoteSingleIdentifier(groupColParsed.table)
              : quoteSingleIdentifier(unquoteIdentifier(inputGroupCol)))
          : "";

        // Only validate numeric column for t-tests — chi-square operates on categorical data
        if (input.testType !== "chi_square") {
          await validateNumericColumn(adapter, input.table, input.column);
          if (input.testType === "ttest_two" && input.column2) {
            await validateNumericColumn(adapter, input.table, input.column2);
          }
        }

        if (input.conditions || input.whereClause) {
          // validateWhereClause() removed
        }

        const { sql: whereSql, params: whereParams } = (input.conditions || input.whereClause)
          ? buildWhereClause(input.conditions, getWhereClause(input))
          : { sql: "", params: [] };

        const conditions = whereSql !== ""
          ? ` AND (${whereSql})`
          : "";

        if (input.testType === "ttest_one") {
          const expectedMean = input.expectedMean ?? 0;

          const statsResult = await adapter.executeReadQuery(
            `WITH data AS (
               SELECT ${safeColumn} as val FROM ${safeTable}
               WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}
             ),
             stats AS (
               SELECT COUNT(val) as n, AVG(val) as mean FROM data
             )
             SELECT stats.n, stats.mean,
                    SUM((data.val - stats.mean) * (data.val - stats.mean)) as sum_sq_diff
             FROM data CROSS JOIN stats`,
             [...whereParams]
          );

          const n = Number(statsResult.rows?.[0]?.["n"] ?? 0);
          if (n < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const mean = Number(statsResult.rows?.[0]?.["mean"] ?? 0);
          const sumSqDiffVal = statsResult.rows?.[0]?.["sum_sq_diff"];
          if (sumSqDiffVal === null) {
            throw new DbMcpError(
              `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }
          const sumSqDiff = Number(sumSqDiffVal ?? 0);
          const variance = sumSqDiff / (n - 1);
          const stdDev = Math.sqrt(variance);
          const df = n - 1;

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

          const tStatistic = (mean - expectedMean) / denom;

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
                 CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ${safeColumn} END as val1,
                 CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ${safeColumn2} END as val2
               FROM ${safeTable} WHERE 1=1${conditions}
             ),
             stats AS (
               SELECT
                 COUNT(val1) as n1, AVG(val1) as mean1,
                 COUNT(val2) as n2, AVG(val2) as mean2
               FROM data
             )
             SELECT
               stats.n1, stats.mean1,
               SUM((data.val1 - stats.mean1) * (data.val1 - stats.mean1)) as sum_sq_diff1,
               stats.n2, stats.mean2,
               SUM((data.val2 - stats.mean2) * (data.val2 - stats.mean2)) as sum_sq_diff2
             FROM data CROSS JOIN stats`,
             [...whereParams]
          );

          const n1 = Number(statsResult.rows?.[0]?.["n1"] ?? 0);
          const n2 = Number(statsResult.rows?.[0]?.["n2"] ?? 0);

          if (n1 < 2 || n2 < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const mean1 = Number(statsResult.rows?.[0]?.["mean1"] ?? 0);
          const mean2 = Number(statsResult.rows?.[0]?.["mean2"] ?? 0);
          const sumSqDiff1Val = statsResult.rows?.[0]?.["sum_sq_diff1"];
          const sumSqDiff2Val = statsResult.rows?.[0]?.["sum_sq_diff2"];
          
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
          
          const var1 = sumSqDiff1 / (n1 - 1);
          const var2 = sumSqDiff2 / (n2 - 1);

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

          const tStatistic = (mean1 - mean2) / denom;

          if (!Number.isFinite(tStatistic)) {
            throw new DbMcpError(
              `Cannot compute t-statistic: var1=${var1.toFixed(4)}, var2=${var2.toFixed(4)}. ` +
                `This may indicate zero variance or non-numeric data.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const dfNum = Math.pow(var1 / n1 + var2 / n2, 2);
          const dfDen =
            Math.pow(var1 / n1, 2) / (n1 - 1) +
            Math.pow(var2 / n2, 2) / (n2 - 1);
          const df = Number.isFinite(dfNum / dfDen)
            ? dfNum / dfDen
            : n1 + n2 - 2;
          const pValue = tDistPValue(tStatistic, df);

          return {
            success: true,
            testType: "ttest_two",
            statistic: tStatistic,
            pValue,
            degreesOfFreedom: df,
            significant: pValue < 0.05,
            details: {
              group1: { mean: mean1, variance: var1, n: n1 },
              group2: { mean: mean2, variance: var2, n: n2 },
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
            [...whereParams]
          );

          const rowTotals = new Map<string, number>();
          const colTotals = new Map<string, number>();
          let grandTotal = 0;

          for (const row of freqResult.rows ?? []) {
            const col1 = String(row["col1"]);
            const col2 = String(row["col2"]);
            const observed = Number(row["observed"]);

            rowTotals.set(col1, (rowTotals.get(col1) ?? 0) + observed);
            colTotals.set(col2, (colTotals.get(col2) ?? 0) + observed);
            grandTotal += observed;
          }

          const observedMap = new Map<string, number>();
          for (const row of freqResult.rows ?? []) {
            const col1 = String(row["col1"]);
            const col2 = String(row["col2"]);
            observedMap.set(JSON.stringify([col1, col2]), Number(row["observed"]));
          }

          let chiSquare = 0;
          for (const col1 of rowTotals.keys()) {
            for (const col2 of colTotals.keys()) {
              const observed = observedMap.get(JSON.stringify([col1, col2])) ?? 0;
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
