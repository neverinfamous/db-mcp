import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowLagLeadOutputSchema } from "../../../sqlite/schemas/index.js";
import { LagLeadSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
} from "../../../sqlite/tools/stats/helpers.js";
import {
  normalizeConvenienceConditions,
  quoteTableColumn,
} from "../../../sqlite/tools/core/convenience.js";

/**
 * LAG/LEAD window functions
 */
export function createLagLeadTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_lag_lead",
    description:
      "Access previous (LAG) or next (LEAD) row values. Useful for comparing consecutive rows.",
    group: "stats",
    inputSchema: LagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    annotations: readOnly("Window Lag/Lead"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = LagLeadSchema.parse(
          resolveAliases(params, {
            valueColumn: "column",
            targetColumn: "column",
            tableName: "table",
            operation: "direction",
          }),
        );
        const queryParams: unknown[] = [];

        // Normalize direction to lowercase (schema describes as LAG/LEAD uppercase)
        const normalizedDirection = input.direction.toLowerCase();

        const tableCheck = await validateWindowTableExists(adapter, input.table);
        await validateColumnInTable(adapter, input.table, input.column);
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
        const sanitizedPartition = input.partitionBy
          ? sanitizePartitionBy(input.partitionBy, tableCheck.table)
          : "";
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const func = normalizedDirection.toUpperCase();
        // Validate defaultValue to prevent SQL injection (CWE-89 remediation)
        let defaultVal = "";
        if (input.defaultValue !== undefined) {
          defaultVal = `, ?`;
          queryParams.push(input.defaultValue);
        }
        const orderByExpr = sanitizeOrderByExpr(input.orderBy, tableCheck.table);
        const safeCol = quoteTableColumn(input.column, tableCheck.table);
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });

        let sql = `
                SELECT ${columns},
                    ${func}(${safeCol}, ${input.offset}${defaultVal}) OVER (${partition} ORDER BY ${orderByExpr}) as ${normalizedDirection}_value
                FROM ${safeTable}
            `;

        if (input.conditions || ("whereClause" in input && input.whereClause)) {
          if (input.conditions && input.conditions.length > 0) {
            for (const cond of input.conditions) {
              if (!cond.isExpression) {
                await validateColumnInTable(adapter, input.table, cond.column);
              }
            }
          }
          const normalizedConditions = input.conditions
            ? normalizeConvenienceConditions(input.conditions, tableCheck.table)
            : undefined;
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy} LIMIT ${input.limit}`;
        if (input.pageOffset !== undefined && input.pageOffset > 0) {
          sql += ` OFFSET ${input.pageOffset}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          direction: normalizedDirection,
          offset: input.offset,
          rowCount: result.rows?.length ?? 0,
          rows:
            result.rows?.map((row) => {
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
