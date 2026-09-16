import { buildWhereClause } from "../../../../utils/where-clause.js";
import {

  validateColumnsExist,
  isNumericType,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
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
        const input = CorrelationSchema.parse(params);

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
            "INVALID_INPUT",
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

        let sql = `SELECT 
          COUNT(*) as n,
          SUM(CAST(${col1} AS REAL)) as sumX,
          SUM(CAST(${col2} AS REAL)) as sumY,
          SUM(CAST(${col1} AS REAL) * CAST(${col2} AS REAL)) as sumXY,
          SUM(CAST(${col1} AS REAL) * CAST(${col1} AS REAL)) as sumX2,
          SUM(CAST(${col2} AS REAL) * CAST(${col2} AS REAL)) as sumY2
          FROM ${table}
          WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        const row = result.rows?.[0];

        if (!row || Number(row["n"]) < 2) {
          return {
            success: true,
            column1: input.column1,
            column2: input.column2,
            n: row ? Number(row["n"]) : 0,
            correlation: null,
            message: "Need at least 2 data points",
          };
        }

        const n = Number(row["n"]);
        const sumX = Number(row["sumX"]);
        const sumY = Number(row["sumY"]);
        const sumXY = Number(row["sumXY"]);
        const sumX2 = Number(row["sumX2"]);
        const sumY2 = Number(row["sumY2"]);

        const numerator = n * sumXY - sumX * sumY;
        const varianceX = Math.max(0, n * sumX2 - sumX * sumX);
        const varianceY = Math.max(0, n * sumY2 - sumY * sumY);
        // Apply Math.sqrt independently to prevent varX * varY from overflowing Number.MAX_VALUE
        const denominator = Math.sqrt(varianceX) * Math.sqrt(varianceY);

        let correlation = denominator === 0 ? null : numerator / denominator;
        
        if (correlation !== null && !Number.isNaN(correlation)) {
          // Clamp to [-1, 1] to correct for floating-point inaccuracies
          correlation = Math.max(-1, Math.min(1, correlation));
        }

        const roundedCorrelation = correlation === null || Number.isNaN(correlation)
          ? null
          : Math.round(correlation * 10000) / 10000;

        return {
          success: true,
          column1: input.column1,
          column2: input.column2,
          n,
          correlation: roundedCorrelation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
