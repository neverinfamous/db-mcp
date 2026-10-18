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
import { WindowRankOutputSchema } from "../../../sqlite/schemas/index.js";
import { RankSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
} from "../../../sqlite/tools/stats/helpers.js";

/**
 * RANK/DENSE_RANK/PERCENT_RANK window functions
 */
export function createRankTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_window_rank",
    description:
      "Calculate rank of rows. RANK leaves gaps after ties, DENSE_RANK does not, PERCENT_RANK gives 0-1 range, CUME_DIST gives cumulative distribution.",
    group: "stats",
    inputSchema: RankSchema,
    outputSchema: WindowRankOutputSchema,
    annotations: readOnly("Window Rank"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = RankSchema.parse(resolveAliases(params, { tableName: "table" }));

        const tableCheck = await validateWindowTableExists(adapter, input.table);
        const orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
        const sanitizedPartition = input.partitionBy
          ? await validatePartitionByColumns(
              adapter,
              input.table,
              input.partitionBy,
            )
          : "";

        const { columnList: columns, hint } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const rankFunc = input.rankType.toUpperCase();
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });

        let sql = `
                SELECT ${columns},
                    ${rankFunc}() OVER (${partition} ORDER BY ${orderByExpr}) as ${input.rankType}
                FROM ${safeTable}
            `;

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
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy} LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          rankType: input.rankType,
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
