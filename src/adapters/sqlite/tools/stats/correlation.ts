import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnsExist,
  isNumericType,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliases } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsCorrelationOutputSchema,
  CorrelationSchema,
} from "../../schemas/stats.js";

/**
 * Correlation between two columns
 */
export function createCorrelationTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_correlation",
    description:
      "Calculate Pearson correlation coefficient between two numeric columns.",
    group: "stats",
    inputSchema: CorrelationSchema,
    outputSchema: StatsCorrelationOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Correlation"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
        });
        const input = CorrelationSchema.parse(aliasedParams);

        await validateColumnsExist(adapter, input.table, [input.column1, input.column2]);

        const tableInfo = await adapter.describeTable(input.table);
        const columnMap = new Map(
          (tableInfo.columns ?? []).map((c) => [
            c.name.toLowerCase(),
            (c.type ?? "").toLowerCase(),
          ]),
        );
        const col1Type = columnMap.get(input.column1.toLowerCase()) ?? "";
        const col2Type = columnMap.get(input.column2.toLowerCase()) ?? "";

        if (!isNumericType(col1Type) || !isNumericType(col2Type)) {
          const nonNumeric = !isNumericType(col1Type)
            ? input.column1
            : input.column2;
          throw new ValidationError(
            `Column '${nonNumeric}' in table '${input.table}' is not numeric (type: ${columnMap.get(nonNumeric.toLowerCase()) ?? "unknown"}). Correlation requires numeric columns.`,
            "VALIDATION_ERROR",
            {
              suggestion:
                "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for correlation analysis.",
              details: {
                resourceType: "column",
                resourceName: nonNumeric,
                tableName: input.table,
              },
            },
          );
        }

        const table = quoteIdentifier(input.table);
        const col1 = quoteIdentifier(input.column1);
        const col2 = quoteIdentifier(input.column2);

        let baseWhere = `WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            baseWhere += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        const avgSql = `SELECT 
          COUNT(*) as n,
          AVG(CAST(${col1} AS REAL)) as avgX,
          AVG(CAST(${col2} AS REAL)) as avgY
          FROM ${table}
          ${baseWhere}`;

        const avgResult = await adapter.executeReadQuery(avgSql, queryParams);
        const avgRow = avgResult.rows?.[0];

        if (!avgRow || Number(avgRow["n"]) < 2) {
          const sampleCount = avgRow ? Number(avgRow["n"]) : 0;
          return {
            success: true,
            column1: input.column1,
            column2: input.column2,
            n: sampleCount,
            sampleSize: sampleCount,
            correlation: null,
            message: "Need at least 2 data points",
          };
        }

        const n = Number(avgRow["n"]);
        
        // SQLite uses IEEE 754 double precision. Protect against NaN/Infinity in formatted SQL
        let avgX = Number(avgRow["avgX"]);
        let avgY = Number(avgRow["avgY"]);
        if (!Number.isFinite(avgX)) avgX = 0;
        if (!Number.isFinite(avgY)) avgY = 0;

        // Second pass: Calculate covariance and variance using the mean (two-pass algorithm)
        // This completely eliminates catastrophic cancellation for large values with small variances
        const varSql = `SELECT 
          SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as covXY,
          SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col1} AS REAL) - (?))) as varX,
          SUM((CAST(${col2} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as varY
          FROM ${table}
          ${baseWhere}`;
          
        const varResult = await adapter.executeReadQuery(varSql, [avgX, avgY, avgX, avgX, avgY, avgY, ...queryParams]);
        const varRow = varResult.rows?.[0];
        
        const covXY = Number(varRow?.["covXY"] ?? 0);
        const varX = Math.max(0, Number(varRow?.["varX"] ?? 0));
        const varY = Math.max(0, Number(varRow?.["varY"] ?? 0));

        // Apply Math.sqrt independently to prevent varX * varY from overflowing Number.MAX_VALUE
        const denominator = Math.sqrt(varX) * Math.sqrt(varY);

        let correlation = denominator === 0 ? null : covXY / denominator;
        
        if (correlation !== null && !Number.isNaN(correlation)) {
          // Clamp to [-1, 1] to correct for floating-point inaccuracies
          correlation = Math.max(-1, Math.min(1, correlation));
        }

        const roundedCorrelation = correlation === null || Number.isNaN(correlation)
          ? null
          : Math.round(correlation * 10000) / 10000;

        let strength: string | undefined;
        let direction: string | undefined;
        if (roundedCorrelation !== null) {
          const abs = Math.abs(roundedCorrelation);
          if (abs >= 0.8) strength = "very strong";
          else if (abs >= 0.6) strength = "strong";
          else if (abs >= 0.4) strength = "moderate";
          else if (abs >= 0.2) strength = "weak";
          else strength = "very weak";

          if (roundedCorrelation > 0) direction = "positive";
          else if (roundedCorrelation < 0) direction = "negative";
          else direction = "none";
        }

        return {
          success: true,
          column1: input.column1,
          column2: input.column2,
          n,
          sampleSize: n,
          correlation: roundedCorrelation,
          strength,
          direction,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
