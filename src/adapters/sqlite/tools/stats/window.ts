import { buildWhereClause } from "../../../../utils/where-clause.js";
import { validateTableExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";

import {
  WindowRankSchema,
  WindowLagLeadSchema
} from "../../schemas/stats/advanced.js";

import {
  WindowRankOutputSchema,
  WindowLagLeadOutputSchema
} from "../../schemas/native.js";

export function createWindowRankTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowRank",
    description: "Calculate window ranking functions (rank, dense_rank, percent_rank, cume_dist) over a partition.",
    group: "stats",
    inputSchema: WindowRankSchema,
    outputSchema: WindowRankOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Rank"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
        });
        const input = WindowRankSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        await validateTableExists(adapter, input.table);

        const table = quoteIdentifier(input.table);
        const rankFunc = input.rankType.toUpperCase();
        
        let partitionSql = "";
        if (input.partitionBy) {
           partitionSql = `PARTITION BY ${input.partitionBy}`;
        }
        
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${input.orderBy})`;

        const selectCols = input.selectColumns && input.selectColumns.length > 0 
          ? input.selectColumns.map(c => quoteIdentifier(c)).join(", ")
          : "*";

        let sql = `SELECT ${selectCols}, ${rankFunc}() ${overClause} as ${input.rankType} FROM ${table}`;

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined)
          );
          if (whereSql) {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        if (input.limit) {
          sql += ` LIMIT ${input.limit}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rankType: input.rankType,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows ?? [],
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createWindowLagLeadTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowLagLead",
    description: "Calculate LAG or LEAD window functions over a partition.",
    group: "stats",
    inputSchema: WindowLagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Lag/Lead"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
        });
        const input = WindowLagLeadSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        await validateTableExists(adapter, input.table);

        const table = quoteIdentifier(input.table);
        const func = input.direction.toUpperCase();
        
        let partitionSql = "";
        if (input.partitionBy) {
           partitionSql = `PARTITION BY ${input.partitionBy}`;
        }
        
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${input.orderBy})`;

        const selectCols = input.selectColumns && input.selectColumns.length > 0 
          ? input.selectColumns.map(c => quoteIdentifier(c)).join(", ")
          : "*";

        const col = quoteIdentifier(input.column);
        let funcCall = `${func}(${col}, ${input.offset})`;
        if (input.defaultValue !== undefined) {
           funcCall = `${func}(${col}, ${input.offset}, ?)`;
           queryParams.push(input.defaultValue);
        }

        let sql = `SELECT ${selectCols}, ${funcCall} ${overClause} as ${input.direction}_value FROM ${table}`;

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined)
          );
          if (whereSql) {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        if (input.limit) {
          sql += ` LIMIT ${input.limit}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          direction: input.direction,
          offset: input.offset,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows ?? [],
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
