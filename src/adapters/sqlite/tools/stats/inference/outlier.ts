import {
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import {
  computePowerOf2Scale,
  fetchOutliersWithRowid,
  resolveOutlierInputAndTarget,
} from "./outlier-helpers.js";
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
import {
  OutlierSchema,
  StatsOutliersOutputSchema,
} from "../../../schemas/stats.js";

const normZero = (v: number): number => (Object.is(v, -0) ? 0 : v);

/**
 * Outlier detection using IQR or Z-score
 */
export function createOutlierTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_outliers",
    description:
      "Detect outliers using IQR (Interquartile Range) or Z-score method.",
    group: "stats",
    inputSchema: OutlierSchema,
    outputSchema: StatsOutliersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Outlier Detection"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const {
          input,
          effectiveTable,
          tableCheck,
          resolvedCol,
          hasExplicitLimit,
          hasExplicitMaxOutliers,
        } = await resolveOutlierInputAndTarget(
          adapter,
          params,
          context.isCodeMode === true,
        );

        const safeTable = formatStatTable(effectiveTable, tableCheck);
        const safeColumn = quoteSingleIdentifier(resolvedCol);

        const effectiveMax =
          hasExplicitLimit && hasExplicitMaxOutliers
            ? Math.min(input.limit, input.maxOutliers)
            : hasExplicitLimit
              ? Math.min(input.limit, 500)
              : input.maxOutliers;
        const queryLimit = effectiveMax;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          effectiveTable,
          tableCheck.table,
          input,
          context.isCodeMode === true,
        );

        const conditions =
          (whereSql !== "" ? ` AND (${whereSql})` : "") +
          ` AND typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999`;

        const pass1Result = await adapter.executeReadQuery(
          `SELECT COUNT(*) as total,
                  AVG(CAST(${safeColumn} AS REAL)) as mean,
                  MIN(CAST(${safeColumn} AS REAL)) as min_val,
                  MAX(CAST(${safeColumn} AS REAL)) as max_val,
                  MAX(ABS(CAST(${safeColumn} AS REAL))) as max_abs,
                  CAST(MIN(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_min,
                  CAST(MAX(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_max,
                  COUNT(CASE WHEN typeof(${safeColumn}) = 'real' THEN 1 END) as real_count
           FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
          whereParams,
        );

        const pass1Row = pass1Result.rows?.[0];
        const total = Number(pass1Row?.["total"] ?? 0);

        if (total === 0) {
          await assertGroupByDynamicNumericColumn(
            adapter,
            effectiveTable,
            tableCheck,
            resolvedCol,
            input.column,
            safeTable,
            safeColumn,
            whereSql,
            whereParams,
          );
          throw new DbMcpError(
            `Insufficient data in table '${effectiveTable}' for outlier detection (need at least 1 point, got 0)`,
            "STATS_INSUFFICIENT_SAMPLE",
            ErrorCategory.VALIDATION,
          );
        }

        const minVal = normZero(Number(pass1Row?.["min_val"] ?? 0));
        const maxVal = normZero(Number(pass1Row?.["max_val"] ?? 0));
        const maxAbs = normZero(Number(pass1Row?.["max_abs"] ?? 0));
        if (
          !Number.isFinite(minVal) ||
          !Number.isFinite(maxVal) ||
          !Number.isFinite(maxAbs)
        ) {
          throw new DbMcpError(
            "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const intMin =
          typeof pass1Row?.["int_min"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min"])
            ? pass1Row["int_min"]
            : null;
        const intMax =
          typeof pass1Row?.["int_max"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_max"])
            ? pass1Row["int_max"]
            : null;
        const isConstantColumn =
          (Number(pass1Row?.["real_count"] ?? 0) === 0 &&
            intMin !== null &&
            intMin === intMax) ||
          (intMin === null && minVal === maxVal) ||
          (Number(pass1Row?.["real_count"] ?? 0) > 0 &&
            intMin !== null &&
            intMin === intMax &&
            minVal === maxVal &&
            Number.isInteger(minVal) &&
            BigInt(minVal).toString() === intMin);
        const useIntShift =
          intMin !== null &&
          maxAbs >= 4503599627370496 &&
          maxAbs <= 9223372036854775808 &&
          maxVal - minVal <= 4503599627370496 &&
          (minVal >= 0 || maxVal < 0);
        const valExpr = useIntShift
          ? `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeColumn}) = 'real' AND ${safeColumn} >= -9223372036854774784.0 AND ${safeColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeColumn} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeColumn} - CAST(CAST(${safeColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`
          : `CAST(${safeColumn} AS REAL)`;
        const addIntBase = (exprVal: number): number => {
          if (!useIntShift || intMin === null || !Number.isFinite(exprVal)) {
            return exprVal;
          }
          const intPart = Math.trunc(exprVal);
          if (!Number.isSafeInteger(intPart)) {
            return Number(intMin) + exprVal;
          }
          const fracPart = exprVal - intPart;
          return Number(BigInt(intMin) + BigInt(intPart)) + fracPart;
        };

        if (input.method === "zscore") {
          const threshold = input.threshold ?? 3;

          if (total === 1 || isConstantColumn) {
            return {
              success: true,
              method: "zscore",
              stats: {
                mean: minVal,
                stdDev: 0,
                lowerBound: minVal,
                upperBound: minVal,
              },
              outlierCount: 0,
              totalRows: total,
              outliers: [],
            };
          }

          let scale = computePowerOf2Scale(maxAbs);
          let scaledMean: number;
          if (useIntShift) {
            const shiftedStats = await adapter.executeReadQuery(
              `SELECT AVG(${valExpr}) as shifted_mean,
                      MAX(ABS(${valExpr})) as shifted_max_abs
               FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
              whereParams,
            );
            const sRow = shiftedStats.rows?.[0];
            const sMaxAbs = Number(sRow?.["shifted_max_abs"] ?? 0);
            scale = computePowerOf2Scale(sMaxAbs);
            scaledMean = Number(sRow?.["shifted_mean"] ?? 0) / scale;
          } else {
            const rawMean = pass1Row?.["mean"];
            if (
              rawMean !== null &&
              rawMean !== undefined &&
              Number.isFinite(Number(rawMean))
            ) {
              scaledMean = Number(rawMean) / scale;
            } else {
              const meanFallback = await adapter.executeReadQuery(
                `SELECT AVG(CAST(${safeColumn} AS REAL) / ?) as scaled_mean
                 FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
                [scale, ...whereParams],
              );
              const fbVal = meanFallback.rows?.[0]?.["scaled_mean"];
              if (
                fbVal === null ||
                fbVal === undefined ||
                !Number.isFinite(Number(fbVal))
              ) {
                throw new DbMcpError(
                  "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
                  "MATH_INVALID_RESULT",
                  ErrorCategory.VALIDATION,
                );
              }
              scaledMean = Number(fbVal);
            }
          }

          const pass2Result = await adapter.executeReadQuery(
            `SELECT SUM(((${valExpr} / ?) - ?) * ((${valExpr} / ?) - ?)) / (COUNT(*) - 1) as scaled_variance
             FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
            [scale, scaledMean, scale, scaledMean, ...whereParams],
          );

          const rawScaledVar = pass2Result.rows?.[0]?.["scaled_variance"];
          if (rawScaledVar === null || rawScaledVar === undefined) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const scaledVariance = Math.max(0, Number(rawScaledVar));
          const exprMean = scaledMean * scale;
          const stdDev = normZero(Math.sqrt(scaledVariance) * scale);

          const exprLowerBound = exprMean - threshold * stdDev;
          const exprUpperBound = exprMean + threshold * stdDev;
          const mean = normZero(addIntBase(exprMean));
          const lowerBound = normZero(addIntBase(exprLowerBound));
          const upperBound = normZero(addIntBase(exprUpperBound));

          if (
            !Number.isFinite(mean) ||
            !Number.isFinite(stdDev) ||
            !Number.isFinite(lowerBound) ||
            !Number.isFinite(upperBound)
          ) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const countResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
               AND (${valExpr} < ? OR ${valExpr} > ?)`,
            [...whereParams, exprLowerBound, exprUpperBound],
          );
          const actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            valExpr,
            conditions,
            whereParams,
            exprLowerBound,
            exprUpperBound,
            queryLimit,
            tableCheck,
          );

          const returnedOutliers = outliers.slice(0, effectiveMax);
          const truncated = actualTotalOutliers > returnedOutliers.length;

          return {
            success: true,
            method: "zscore",
            stats: { mean, stdDev, lowerBound, upperBound },
            outlierCount: actualTotalOutliers,
            totalRows: total,
            outliers: returnedOutliers,
            ...(truncated
              ? { truncated: true, totalOutliers: actualTotalOutliers }
              : {}),
          };
        } else {
          // IQR method
          const multiplier = input.threshold ?? 1.5;
          const n = total;

          if (n === 1 || isConstantColumn) {
            return {
              success: true,
              method: "iqr",
              stats: {
                q1: minVal,
                q3: minVal,
                iqr: 0,
                lowerBound: minVal,
                upperBound: minVal,
              },
              outlierCount: 0,
              totalRows: n,
              outliers: [],
            };
          }

          const q1Idx = Math.floor(n * 0.25);
          const q3Idx = Math.floor(n * 0.75);

          const q1Result = await adapter.executeReadQuery(
            `SELECT ${valExpr} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q1Idx],
          );

          const q3Result = await adapter.executeReadQuery(
            `SELECT ${valExpr} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q3Idx],
          );

          const exprQ1 = Number(q1Result.rows?.[0]?.["value"] ?? 0);
          const exprQ3 = Number(q3Result.rows?.[0]?.["value"] ?? 0);
          const iqr = normZero(exprQ3 - exprQ1);

          const exprLowerBound = exprQ1 - multiplier * iqr;
          const exprUpperBound = exprQ3 + multiplier * iqr;
          const q1 = normZero(addIntBase(exprQ1));
          const q3 = normZero(addIntBase(exprQ3));
          const lowerBound = normZero(addIntBase(exprLowerBound));
          const upperBound = normZero(addIntBase(exprUpperBound));

          if (
            !Number.isFinite(q1) ||
            !Number.isFinite(q3) ||
            !Number.isFinite(iqr) ||
            !Number.isFinite(lowerBound) ||
            !Number.isFinite(upperBound)
          ) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const countResultOuter = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
               AND (${valExpr} < ? OR ${valExpr} > ?)`,
            [...whereParams, exprLowerBound, exprUpperBound],
          );
          const actualTotalOutliers = Number(
            countResultOuter.rows?.[0]?.["c"] ?? 0,
          );

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            valExpr,
            conditions,
            whereParams,
            exprLowerBound,
            exprUpperBound,
            queryLimit,
            tableCheck,
          );

          const returnedOutliers = outliers.slice(0, effectiveMax);
          const truncated = actualTotalOutliers > returnedOutliers.length;

          return {
            success: true,
            method: "iqr",
            stats: { q1, q3, iqr, lowerBound, upperBound },
            outlierCount: actualTotalOutliers,
            totalRows: n,
            outliers: returnedOutliers,
            ...(truncated
              ? { truncated: true, totalOutliers: actualTotalOutliers }
              : {}),
          };
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
