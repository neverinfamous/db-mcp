import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowMovingAvgOutputSchema } from "../../../sqlite/schemas/index.js";
import { MovingAverageSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  validateNumericColumn,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
} from "../../../sqlite/tools/stats/helpers.js";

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
          resolveAliases(params, {
            valueColumn: "column",
            targetColumn: "column",
            tableName: "table",
          }),
        );

        const tableCheck = await validateWindowTableExists(adapter, input.table);
        const resolvedCol = await validateColumnInTable(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);
        const orderByExpr = await validateOrderByColumns(adapter, input.table, input.orderBy);
        const sanitizedPartition = input.partitionBy
          ? await validatePartitionByColumns(adapter, input.table, input.partitionBy)
          : "";

        const { columnList: columns, hint } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
          resolvedCol,
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const preceding = input.preceding ?? input.windowSize - 1;
        const following = input.following ?? 0;
        let frameClause = "";
        if (preceding > 0 && following > 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND ${following} FOLLOWING`;
        } else if (preceding > 0 && following === 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW`;
        } else if (preceding === 0 && following > 0) {
          frameClause = `ROWS BETWEEN CURRENT ROW AND ${following} FOLLOWING`;
        } else {
          frameClause = `ROWS BETWEEN CURRENT ROW AND CURRENT ROW`;
        }
        const safeCol = quoteSingleIdentifier(resolvedCol);
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const finiteExpr = `CASE WHEN typeof(${safeCol}) IN ('integer', 'real') AND ${safeCol} > -9e999 AND ${safeCol} < 9e999 THEN ${safeCol} END`;

        let whereFragment = "";
        if (input.conditions || ("whereClause" in input && input.whereClause)) {
          let normalizedConditions: WhereCondition[] | undefined;
          if (input.conditions && input.conditions.length > 0) {
            normalizedConditions = [];
            for (const cond of input.conditions) {
              if (cond.isExpression) {
                normalizedConditions.push(cond);
              } else {
                const resolvedCondCol = await validateColumnInTable(
                  adapter,
                  input.table,
                  cond.column,
                );
                if (/^(rowid|_rowid_|oid)$/i.test(resolvedCondCol)) {
                  normalizedConditions.push({
                    ...cond,
                    column: resolvedCondCol.toLowerCase(),
                    isExpression: true,
                  });
                } else {
                  normalizedConditions.push({
                    ...cond,
                    column: quoteSingleIdentifier(resolvedCondCol),
                  });
                }
              }
            }
          }
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereFragment = ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;

        const buildQuery = (avgExpr: string): string => {
          let sql = `
                SELECT ${columns},
                    ${avgExpr} as moving_avg
                FROM ${safeTable}${whereFragment} ${outerOrderBy} LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0) {
            sql += ` OFFSET ${input.offset}`;
          }
          return sql;
        };

        const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ${frameClause})`;
        let result = await adapter.executeReadQuery(
          buildQuery(`AVG(${finiteExpr}) ${windowClause}`),
          queryParams,
        );

        if (
          result.rows?.some(
            (r) =>
              typeof r["moving_avg"] === "number" &&
              !Number.isFinite(r["moving_avg"]),
          )
        ) {
          const scale = "9.332636185032189e-302"; // 2^-1000 (lossless IEEE-754 mantissa scaling)
          result = await adapter.executeReadQuery(
            buildQuery(
              `(AVG((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`,
            ),
            queryParams,
          );
        }

        const response: Record<string, unknown> = {
          success: true,
          valueColumn: input.column,
          windowSize: input.windowSize,
          ...(input.preceding !== undefined ? { preceding: input.preceding } : {}),
          ...(input.following !== undefined ? { following: input.following } : {}),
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
