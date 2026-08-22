import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  validateNumericColumn,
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
  StatsPercentileOutputSchema,
  PercentileSchema,
} from "../../schemas/stats.js";

/**
 * Percentiles
 */
export function createPercentileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_percentile",
    description:
      "Calculate percentiles (median, quartiles, etc.) for a column.",
    group: "stats",
    inputSchema: PercentileSchema,
    outputSchema: StatsPercentileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Percentile"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = PercentileSchema.parse(params);
        const queryParams: unknown[] = [];

        const invalidPercentiles = input.percentiles.filter(
          (p) => p < 0 || p > 100,
        );
        if (invalidPercentiles.length > 0) {
          throw new ValidationError(
            `Percentile values must be between 0 and 100. Invalid: ${invalidPercentiles.join(", ")}`,
            "INVALID_INPUT",
            {
              details: {
                invalidPercentiles,
              },
            },
          );
        }

        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const table = sanitizeIdentifier(input.table);
        const column = sanitizeIdentifier(input.column);

        let sql = `SELECT ${column} as value FROM ${table} WHERE ${column} IS NOT NULL`;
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
        sql += ` ORDER BY ${column}`;

        const result = await adapter.executeReadQuery(sql, queryParams);
        const rows = result.rows ?? [];
        if (rows.length === 0) {
          return {
            success: true,
            percentiles: input.percentiles.map((p) => ({
              percentile: p,
              value: null,
            })),
          };
        }

        const percentiles = input.percentiles.map((p) => {
          const index = Math.ceil((p / 100) * rows.length) - 1;
          const safeIndex = Math.max(0, Math.min(index, rows.length - 1));
          const row = rows[safeIndex];
          return {
            percentile: p,
            value: row ? Number(row["value"]) : null,
          };
        });

        return {
          success: true,
          column: input.column,
          count: rows.length,
          percentiles,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
