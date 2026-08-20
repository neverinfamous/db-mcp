import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  isNumericType,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../../utils/index.js";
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

        await validateColumnExists(adapter, input.table, input.column1);
        await validateColumnExists(adapter, input.table, input.column2);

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

        const table = sanitizeIdentifier(input.table);
        const col1 = sanitizeIdentifier(input.column1);
        const col2 = sanitizeIdentifier(input.column2);

        let sql = `SELECT ${col1} as x, ${col2} as y
                  FROM ${table}
                  WHERE ${col1} IS NOT NULL AND ${col2} IS NOT NULL`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            input.whereClause,
          );
          if (whereSql !== "") {
            sql += ` AND ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        const pairs = (result.rows ?? []).map((r) => ({
          x: r["x"] as number,
          y: r["y"] as number,
        }));

        if (pairs.length < 2) {
          return {
            success: true,
            correlation: null,
            message: "Need at least 2 data points",
          };
        }

        const n = pairs.length;
        const sumX = pairs.reduce((s, p) => s + p.x, 0);
        const sumY = pairs.reduce((s, p) => s + p.y, 0);
        const sumXY = pairs.reduce((s, p) => s + p.x * p.y, 0);
        const sumX2 = pairs.reduce((s, p) => s + p.x * p.x, 0);
        const sumY2 = pairs.reduce((s, p) => s + p.y * p.y, 0);

        const numerator = n * sumXY - sumX * sumY;
        const denominator = Math.sqrt(
          (n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY),
        );

        const correlation = denominator === 0 ? 0 : numerator / denominator;
        const roundedCorrelation = Number.isNaN(correlation)
          ? null
          : Math.round(correlation * 10000) / 10000;

        return {
          success: true,
          column1: input.column1,
          column2: input.column2,
          n: pairs.length,
          correlation: roundedCorrelation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
