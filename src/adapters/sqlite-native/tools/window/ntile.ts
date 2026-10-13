import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";

import { resolveAliases } from "../../../sqlite/types.js";
import { WindowNtileOutputSchema } from "../../../sqlite/schemas/index.js";
import { NtileSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
} from "./helpers.js";
import { formatCellValue } from "../../../sqlite/tools/stats/helpers.js";

/**
 * NTILE (divide into buckets/quantiles)
 */
export function createNtileTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_window_ntile",
    description:
      "Divide rows into N buckets. E.g., 4 buckets = quartiles, 10 = deciles, 100 = percentiles.",
    group: "stats",
    inputSchema: NtileSchema,
    outputSchema: WindowNtileOutputSchema,
    annotations: readOnly("Window Ntile"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = NtileSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            numBuckets: "buckets",
            tiles: "buckets",
            n: "buckets",
          })
        );
        const queryParams: unknown[] = [];

        const tableCheck = await validateWindowTableExists(adapter, input.table);
        await validateOrderByColumns(adapter, input.table, input.orderBy);
        if (input.partitionBy) {
          await validatePartitionByColumns(adapter, input.table, input.partitionBy);
        }

        const { columnList: columns, hint } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
          "ntile"
        );
        const partition = input.partitionBy
          ? `PARTITION BY ${sanitizePartitionBy(input.partitionBy)}`
          : "";
        const orderByExpr = sanitizeOrderByExpr(input.orderBy);

        let sql = `
                SELECT ${columns},
                    NTILE(${input.buckets}) OVER (${partition} ORDER BY ${orderByExpr}) as ntile
                FROM ${tableCheck.schema ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}` : quoteSingleIdentifier(tableCheck.table)}
            `;

        if (input.conditions || ('whereClause' in input && input.whereClause)) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            getWhereClause(input)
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
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          buckets: input.buckets,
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
