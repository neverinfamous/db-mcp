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
import { quoteIdentifier } from "../../../../utils/index.js";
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

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);

        let whereSql = "";
        if (input.conditions || input.whereClause) {
          const { sql: wSql, params: wParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (wSql !== "") {
            whereSql = wSql;
            queryParams.push(...wParams);
          }
        }

        let countSql = `SELECT COUNT(${column}) as count FROM ${table} WHERE ${column} IS NOT NULL`;
        if (whereSql !== "") {
          countSql += ` AND ${whereSql}`;
        }
        
        const countResult = await adapter.executeReadQuery(countSql, queryParams);
        const count = Number(countResult.rows?.[0]?.["count"] ?? 0);
        
        if (count === 0) {
          return {
            success: true,
            column: input.column,
            count: 0,
            percentiles: input.percentiles.map((p) => ({
              percentile: p,
              value: null,
            })),
          };
        }

        const percentiles = [];
        if (input.percentiles.length > 0) {
          const selectParts = input.percentiles.map((p, i) => {
            const index = Math.ceil((p / 100) * count) - 1;
            const safeIndex = Math.max(0, Math.min(index, count - 1));
            
            let pSql = `SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL`;
            if (whereSql !== "") {
              pSql += ` AND ${whereSql}`;
            }
            pSql += ` ORDER BY ${column} LIMIT 1 OFFSET ${safeIndex}`;
            return `(${pSql}) as p${i}`;
          });

          // Duplicate queryParams for each percentile subquery, as each subquery includes the where clause
          const multiQueryParams = [];
          for (const _ of input.percentiles) {
            multiQueryParams.push(...queryParams);
          }

          const pResult = await adapter.executeReadQuery(`SELECT ${selectParts.join(', ')}`, multiQueryParams);
          const pRow = pResult.rows?.[0];

          for (let i = 0; i < input.percentiles.length; i++) {
            const p = input.percentiles[i];
            const val = pRow ? Number(pRow[`p${i}`]) : null;
            percentiles.push({
              percentile: p,
              value: val !== null && Number.isNaN(val) ? null : val,
            });
          }
        }

        return {
          success: true,
          column: input.column,
          count: count,
          percentiles,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
