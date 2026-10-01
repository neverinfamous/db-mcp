import { buildWhereClause } from "../../../../../utils/where-clause.js";
import { validateColumnExists, validateNumericColumn } from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../../utils/index.js";
import { resolveAliases } from "../../../types.js";
import { formatHandlerError, ValidationError, DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { OutlierSchema } from "../../../schemas/stats.js";
import { StatsOutliersOutputSchema } from "../../../schemas/stats.js";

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = OutlierSchema.parse(aliasedParams);

        // Validate maxOutliers bounds (was previously .min(1).max(500) in schema, moved here to avoid refinement leak)
        if (
          input.maxOutliers !== undefined &&
          (input.maxOutliers < 1 || input.maxOutliers > 500)
        ) {
          throw new ValidationError(
            `'maxOutliers' must be between 1 and 500 (got ${input.maxOutliers})`,
            "VALIDATION_ERROR"
          );
        }

        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        const queryLimit = Math.max(input.limit, input.maxOutliers);

        if (input.conditions || input.whereClause) {
          // validateWhereClause() removed
        }

        const { sql: whereSql, params: whereParams } = (input.conditions || input.whereClause)
          ? buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined))
          : { sql: "", params: [] };

        const conditions = (whereSql !== "" ? ` AND (${whereSql})` : "") +
          ` AND typeof(${safeColumn}) IN ('integer', 'real') AND CAST(${safeColumn} AS TEXT) NOT IN ('Inf', '-Inf', 'NaN')`;

        if (input.method === "zscore") {
          const threshold = input.threshold ?? 3;

          const statsResult = await adapter.executeReadQuery(
            `SELECT AVG(${safeColumn}) as mean,
                    (SUM((${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions})) *
                         (${safeColumn} - (SELECT AVG(${safeColumn}) FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}))) /
                     (COUNT(*) - 1)) as variance,
                    COUNT(*) as total
             FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
             [...whereParams, ...whereParams, ...whereParams]
          );

          const rawMean = statsResult.rows?.[0]?.["mean"];
          const rawVariance = statsResult.rows?.[0]?.["variance"];
          const total = Number(statsResult.rows?.[0]?.["total"] ?? 0);

          if (total === 0) {
            throw new DbMcpError(
              `Insufficient data in table '${input.table}' for outlier detection (need at least 1 point, got 0)`,
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const mean = Number(rawMean ?? 0);

          if (total === 1) {
            return {
              success: true,
              method: "zscore",
              stats: { mean, stdDev: 0, lowerBound: mean, upperBound: mean },
              outlierCount: 0,
              totalRows: 1,
              outliers: [],
            };
          }

          if (rawMean === null || rawVariance === null) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION
            );
          }

          const variance = Number(rawVariance);
          const stdDev = Math.sqrt(variance);

          const lowerBound = mean - threshold * stdDev;
          const upperBound = mean + threshold * stdDev;

          if (
            !Number.isFinite(mean) ||
            !Number.isFinite(stdDev) ||
            !Number.isFinite(lowerBound) ||
            !Number.isFinite(upperBound)
          ) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION
            );
          }

          let outlierRows: Record<string, unknown>[] = [];
          let actualTotalOutliers = 0;
          try {
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as c FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
              [...whereParams, lowerBound, upperBound]
            );
            actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

            const outlierResult = await adapter.executeReadQuery(
              `SELECT rowid, ${safeColumn} as value FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)
               LIMIT ${queryLimit}`,
              [...whereParams, lowerBound, upperBound]
            );
            outlierRows = outlierResult.rows ?? [];
          } catch {
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as c FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
              [...whereParams, lowerBound, upperBound]
            );
            actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

            const outlierResult = await adapter.executeReadQuery(
              `SELECT ${safeColumn} as value FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)
               LIMIT ${queryLimit}`,
              [...whereParams, lowerBound, upperBound]
            );
            outlierRows = outlierResult.rows ?? [];
          }

          const outliers = outlierRows.map((row) => {
            const rowid = row["rowid"];
            return {
              value: Number(row["value"]),
              ...(typeof rowid === "number" ? { rowid } : {}),
            };
          });

          const maxOut = input.maxOutliers;
          const returnedOutliers = outliers.slice(0, maxOut);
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

          const countResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}`,
            [...whereParams]
          );
          
          const n = Number(countResult.rows?.[0]?.["c"] ?? 0);

          if (n === 0) {
            throw new DbMcpError(
              `Insufficient data in table '${input.table}' for outlier detection (need at least 1 point, got 0)`,
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const q1Idx = Math.floor(n * 0.25);
          const q3Idx = Math.floor(n * 0.75);

          const q1Result = await adapter.executeReadQuery(
            `SELECT ${safeColumn} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q1Idx]
          );
          
          const q3Result = await adapter.executeReadQuery(
            `SELECT ${safeColumn} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q3Idx]
          );
          
          const q1 = Number(q1Result.rows?.[0]?.["value"] ?? 0);
          const q3 = Number(q3Result.rows?.[0]?.["value"] ?? 0);
          const iqr = q3 - q1;

          const lowerBound = q1 - multiplier * iqr;
          const upperBound = q3 + multiplier * iqr;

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
              ErrorCategory.VALIDATION
            );
          }

          let outlierRows: Record<string, unknown>[] = [];
          let actualTotalOutliers = 0;
          try {
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as c FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
              [...whereParams, lowerBound, upperBound]
            );
            actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

            const outlierResult = await adapter.executeReadQuery(
              `SELECT rowid, ${safeColumn} as value FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)
               LIMIT ${queryLimit}`,
              [...whereParams, lowerBound, upperBound]
            );
            outlierRows = outlierResult.rows ?? [];
          } catch {
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as c FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
              [...whereParams, lowerBound, upperBound]
            );
            actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

            const outlierResult = await adapter.executeReadQuery(
              `SELECT ${safeColumn} as value FROM ${safeTable}
               WHERE ${safeColumn} IS NOT NULL${conditions}
                 AND (${safeColumn} < ? OR ${safeColumn} > ?)
               LIMIT ${queryLimit}`,
              [...whereParams, lowerBound, upperBound]
            );
            outlierRows = outlierResult.rows ?? [];
          }

          const outliers = outlierRows.map((row) => {
            const rowid = row["rowid"];
            return {
              value: Number(row["value"]),
              ...(typeof rowid === "number" ? { rowid } : {}),
            };
          });

          const maxOut = input.maxOutliers;
          const returnedOutliers = outliers.slice(0, maxOut);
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
