import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowMovingAvgOutputSchema } from "../../../sqlite/schemas/index.js";
import { MovingAverageSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
  validateNumericColumn,
} from "./helpers.js";
import { formatCellValue } from "../../../sqlite/tools/stats/helpers.js";

/**
 * Moving average
 */
export function createMovingAverageTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_moving_avg",
    description:
      "Calculate moving (rolling) average. Useful for smoothing time series data.",
    group: "stats",
    inputSchema: MovingAverageSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    annotations: readOnly("Window Moving Average"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = MovingAverageSchema.parse(
          resolveAliases(params, { valueColumn: "column", tableName: "table" }),
        );

        await validateWindowTableExists(adapter, input.table);
        await validateColumnInTable(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);
        await validateOrderByColumns(adapter, input.table, input.orderBy);
        if (input.partitionBy) {
          await validatePartitionByColumns(adapter, input.table, input.partitionBy);
        }

        const { columnList: columns, hint } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
          input.column,
        );
        const partition = input.partitionBy
          ? `PARTITION BY ${sanitizePartitionBy(input.partitionBy)}`
          : "";
        const preceding = input.windowSize - 1;
        const orderByExpr = sanitizeOrderByExpr(input.orderBy);

        let sql = `
                SELECT ${columns},
                    AVG(${quoteIdentifier(input.column)}) OVER (${partition} ORDER BY ${orderByExpr} ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW) as moving_avg
                FROM ${quoteIdentifier(input.table)}
            `;

        if (input.conditions || ('whereClause' in input && input.whereClause)) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined)
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = input.partitionBy
          ? `ORDER BY ${sanitizePartitionBy(input.partitionBy)}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy} LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          valueColumn: input.column,
          windowSize: input.windowSize,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows?.map((row) => {
            const formattedRow: Record<string, unknown> = {};
            for (const key in row) {
              formattedRow[key] = formatCellValue(row[key]);
            }
            return formattedRow;
          }) ?? [],
        };
        if (hint) response["hint"] = hint;
        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
