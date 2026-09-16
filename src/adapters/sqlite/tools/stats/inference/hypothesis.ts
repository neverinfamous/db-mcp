import { buildWhereClause } from "../../../../../utils/where-clause.js";
import {

  validateColumnsExist,
  validateNumericColumn,
  VALID_TEST_TYPES,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { HypothesisSchema } from "../../../schemas/stats.js";
import { StatsHypothesisOutputSchema } from "../../../schemas/stats.js";
import { tDistPValue, chiSquarePValue } from "../math-helpers.js";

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
        const input = HypothesisSchema.parse(params);

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        if (
          !input.testType ||
          !VALID_TEST_TYPES.includes(
            input.testType as (typeof VALID_TEST_TYPES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid testType '${input.testType ?? ""}'. Must be one of: ${VALID_TEST_TYPES.join(", ")}`,
          );
        }

        const colsToValidate = [input.column];
        if (input.testType === "ttest_two" && input.column2) {
          colsToValidate.push(input.column2);
        } else if (input.testType === "chi_square" && input.groupColumn) {
          colsToValidate.push(input.groupColumn);
        }
        await validateColumnsExist(adapter, input.table, colsToValidate);

        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);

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
          ? buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined))
          : { sql: "", params: [] };

        const conditions = whereSql !== ""
          ? ` AND ${whereSql}`
          : "";

        if (input.testType === "ttest_one") {
          const expectedMean = input.expectedMean ?? 0;

          const statsResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as n, AVG(${safeColumn}) as mean,
                    SUM((${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions})) *
                        (${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}))) /
                    (COUNT(*) - 1) as variance
             FROM ${safeTable} WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
             [...whereParams, ...whereParams, ...whereParams]
          );

          const n = Number(statsResult.rows?.[0]?.["n"] ?? 0);
          const mean = Number(statsResult.rows?.[0]?.["mean"] ?? 0);
          const variance = Number(statsResult.rows?.[0]?.["variance"] ?? 0);
          const stdDev = Math.sqrt(variance);
          const df = n - 1;

          if (n < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          if (!Number.isFinite(stdDev)) {
            throw new DbMcpError(
              `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
                `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const tStatistic = (mean - expectedMean) / (stdDev / Math.sqrt(n));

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

          const safeColumn2 = quoteIdentifier(input.column2);

          const statsResult = await adapter.executeReadQuery(
            `SELECT
               COUNT(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ${safeColumn} END) as n1,
               AVG(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ${safeColumn} END) as mean1,
               SUM(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN
                   (${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions})) *
                   (${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}))
               END) /
               (COUNT(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ${safeColumn} END) - 1) as var1,
               COUNT(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ${safeColumn2} END) as n2,
               AVG(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ${safeColumn2} END) as mean2,
               SUM(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN
                   (${safeColumn2} - (SELECT AVG(${safeColumn2}) FROM ${safeTable} WHERE typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999${conditions})) *
                   (${safeColumn2} - (SELECT AVG(${safeColumn2}) FROM ${safeTable} WHERE typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999${conditions}))
               END) /
               (COUNT(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ${safeColumn2} END) - 1) as var2
             FROM ${safeTable} WHERE 1=1${conditions}`,
             [...whereParams, ...whereParams, ...whereParams, ...whereParams, ...whereParams]
          );

          const n1 = Number(statsResult.rows?.[0]?.["n1"] ?? 0);
          const n2 = Number(statsResult.rows?.[0]?.["n2"] ?? 0);
          const mean1 = Number(statsResult.rows?.[0]?.["mean1"] ?? 0);
          const mean2 = Number(statsResult.rows?.[0]?.["mean2"] ?? 0);
          const var1 = Number(statsResult.rows?.[0]?.["var1"] ?? 0);
          const var2 = Number(statsResult.rows?.[0]?.["var2"] ?? 0);

          if (n1 < 2 || n2 < 2) {
            throw new DbMcpError(
              "Insufficient sample size for t-test",
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          if (!Number.isFinite(var1) || !Number.isFinite(var2)) {
            throw new DbMcpError(
              `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
                `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
              "STATS_COMPUTATION_FAILED",
              ErrorCategory.VALIDATION,
            );
          }

          const tStatistic = (mean1 - mean2) / Math.sqrt(var1 / n1 + var2 / n2);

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

          const safeGroupColumn = quoteIdentifier(input.groupColumn);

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
            observedMap.set(`${col1}|${col2}`, Number(row["observed"]));
          }

          let chiSquare = 0;
          for (const col1 of rowTotals.keys()) {
            for (const col2 of colTotals.keys()) {
              const observed = observedMap.get(`${col1}|${col2}`) ?? 0;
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
