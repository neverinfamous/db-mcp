/**
 * Advanced Statistics Tools
 *
 * Analytical tools: correlation, top-N, distinct values, summary stats, frequency.
 */

import {
  validateColumnExists,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import {
  preprocessSingleColumnStatParams,
  resolveSingleColumnStatTarget,
} from "./single-column-target.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsDistinctOutputSchema,
  StatsFrequencyOutputSchema,
  DistinctValuesSchema,
  FrequencySchema,
} from "../../schemas/stats.js";

export {
  preprocessSingleColumnStatParams,
  resolveSingleColumnStatTarget,
} from "./single-column-target.js";
export { createCorrelationTool } from "./correlation.js";
export { createTopNTool } from "./top-n.js";
export { createSummaryStatsTool } from "./summary.js";

/**
 * Distinct values
 */
export function createDistinctValuesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_distinct",
    description: "Get distinct values from a column.",
    group: "stats",
    inputSchema: DistinctValuesSchema,
    outputSchema: StatsDistinctOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Distinct Values"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const unwrappedParams = unwrapStatsTupleOrMapParams(
          params,
          "statsDistinct",
        );
        let aliasedParams = resolveAliasesMoved(unwrappedParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          targetColumn: "column",
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        const pre = await preprocessSingleColumnStatParams(
          adapter,
          aliasedParams,
        );
        aliasedParams = pre.aliasedParams;
        const input = DistinctValuesSchema.parse(aliasedParams);

        if (input.table === undefined || input.table === null)
          throw new ValidationError("table is required");
        if (input.column === undefined || input.column === null)
          throw new ValidationError("column is required");

        const target = await resolveSingleColumnStatTarget(
          adapter,
          unwrappedParams,
          aliasedParams,
          input.table,
          input.column,
          pre.unsplitTableCandidate,
          "limit",
          (overrides) => {
            DistinctValuesSchema.parse(overrides);
          },
        );
        const tableName = target.tableName;
        const columnName = target.columnName;
        const tableCheck = target.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );
        const whereSqlStr = whereSql !== "" ? ` WHERE ${whereSql}` : "";
        const selectExpr =
          "CASE WHEN typeof(_mcp_val) = 'integer' AND (_mcp_val > 9007199254740991 OR _mcp_val < -9007199254740991) THEN CAST(_mcp_val AS TEXT) ELSE _mcp_val END";
        const sql = `SELECT ${selectExpr} as value FROM (SELECT DISTINCT ${column} as _mcp_val FROM ${table}${whereSqlStr} ORDER BY ${column} ASC LIMIT ${input.limit})`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(
          distinctSql,
          queryParams,
        );
        const distinctCount = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        const rawValues =
          result.rows?.map((r) => formatCellValue(r["value"])) ?? [];

        return {
          success: true,
          column: rawColName,
          distinctCount: distinctCount,
          values: rawValues,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Value frequency distribution
 */
export function createFrequencyTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_frequency",
    description: "Get frequency distribution of values in a column.",
    group: "stats",
    inputSchema: FrequencySchema,
    outputSchema: StatsFrequencyOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Frequency"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const unwrappedParams = unwrapStatsTupleOrMapParams(
          params,
          "statsFrequency",
        );
        let aliasedParams = resolveAliasesMoved(unwrappedParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          targetColumn: "column",
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        const pre = await preprocessSingleColumnStatParams(
          adapter,
          aliasedParams,
        );
        aliasedParams = pre.aliasedParams;
        const input = FrequencySchema.parse(aliasedParams);

        let tableName = input.table;
        let columnName = input.column;

        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null)
          throw new ValidationError("column is required");

        const target = await resolveSingleColumnStatTarget(
          adapter,
          unwrappedParams,
          aliasedParams,
          tableName,
          columnName,
          pre.unsplitTableCandidate,
          "limit",
          (overrides) => {
            FrequencySchema.parse(overrides);
          },
        );
        tableName = target.tableName;
        columnName = target.columnName;
        const tableCheck = target.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);
        const valueExpr = `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;

        let sql = `SELECT ${valueExpr} as _mcp_val, COUNT(*) as _mcp_freq
                  FROM ${table}`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );
        let whereSqlStr = "";
        if (whereSql !== "") {
          whereSqlStr = ` WHERE ${whereSql}`;
          sql += whereSqlStr;
        }
        sql += ` GROUP BY ${column} ORDER BY _mcp_freq DESC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(
          distinctSql,
          queryParams,
        );
        const distinctValues = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          column: rawColName,
          distinctValues: distinctValues,
          distribution: result.rows?.map((r) => ({
            value: formatCellValue(r["_mcp_val"]),
            frequency: Number(r["_mcp_freq"]),
          })),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
