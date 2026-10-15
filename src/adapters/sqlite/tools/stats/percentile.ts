import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliases } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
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
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          columnName: "column",
          col: "column",
          percentile: "percentiles",
          p: "percentiles",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        const input = PercentileSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const table = formatStatTable(input.table, tableCheck);
        const colParsed = parseTableReference(input.column);
        const column =
          colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
            ? quoteSingleIdentifier(colParsed.table)
            : quoteSingleIdentifier(unquoteIdentifier(input.column));

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            input.table,
            tableCheck.table,
            input,
          );

        let countSql = `SELECT COUNT(${column}) as count FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999`;
        if (whereSql !== "") {
          countSql += ` AND (${whereSql})`;
        }

        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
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

            let pSql = `SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999`;
            if (whereSql !== "") {
              pSql += ` AND (${whereSql})`;
            }
            pSql += ` ORDER BY ${column} LIMIT 1 OFFSET ${safeIndex}`;
            return `(${pSql}) as p${i}`;
          });

          const multiQueryParams: unknown[] = [];
          input.percentiles.forEach(() => {
            multiQueryParams.push(...queryParams);
          });

          const pResult = await adapter.executeReadQuery(
            `SELECT ${selectParts.join(", ")}`,
            multiQueryParams,
          );
          const pRow = pResult.rows?.[0];

          for (let i = 0; i < input.percentiles.length; i++) {
            const p = input.percentiles[i];
            const rawVal = pRow ? pRow[`p${i}`] : null;
            let finalVal: number | null = null;
            if (rawVal !== null && rawVal !== undefined) {
              const numVal = Number(rawVal);
              if (Number.isFinite(numVal)) {
                finalVal = numVal;
              }
            }
            percentiles.push({
              percentile: p,
              value: finalVal,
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

