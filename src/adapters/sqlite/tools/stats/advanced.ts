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
} from "./helpers.js";
import { resolveTopNDistinctInputAndTarget } from "./topn-distinct-resolution.js";
import {
  extractDirectDistinctDottedContext,
  extractDirectFrequencyDottedContext,
} from "../../schemas/stats/topn-distinct-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  DistinctPostPreprocessSchema,
  DistinctValuesCodeModeValidationSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  FrequencyCodeModeValidationSchema,
  FrequencyPostPreprocessSchema,
  FrequencySchema,
  FrequencyValidationSchema,
  preprocessDistinctCodeModeInput,
  preprocessDistinctDirectParams,
  preprocessFrequencyCodeModeInput,
  preprocessFrequencyDirectParams,
  StatsDistinctOutputSchema,
  StatsFrequencyOutputSchema,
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        const resolved = await resolveTopNDistinctInputAndTarget(
          adapter,
          params,
          isCodeMode,
          {
            methodName: "statsDistinct",
            limitKey: "limit",
            directPreprocess: preprocessDistinctDirectParams,
            extractDirectDotted: extractDirectDistinctDottedContext,
            parseDirect: (raw) => DistinctValuesValidationSchema.parse(raw),
            codeModePreprocess: preprocessDistinctCodeModeInput,
            parseCodeMode: (raw) =>
              DistinctValuesCodeModeValidationSchema.parse(raw),
            reparsePostPreprocess: (overrides) => {
              DistinctPostPreprocessSchema.parse(overrides);
            },
          },
        );
        const input = resolved.input;
        const tableName = resolved.tableName;
        const columnName = resolved.columnName;
        const tableCheck = resolved.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
          isCodeMode,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
            isCodeMode,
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        const resolved = await resolveTopNDistinctInputAndTarget(
          adapter,
          params,
          isCodeMode,
          {
            methodName: "statsFrequency",
            limitKey: "limit",
            directPreprocess: preprocessFrequencyDirectParams,
            extractDirectDotted: extractDirectFrequencyDottedContext,
            parseDirect: (raw) => FrequencyValidationSchema.parse(raw),
            codeModePreprocess: preprocessFrequencyCodeModeInput,
            parseCodeMode: (raw) => FrequencyCodeModeValidationSchema.parse(raw),
            reparsePostPreprocess: (overrides) => {
              FrequencyPostPreprocessSchema.parse(overrides);
            },
          },
        );
        const input = resolved.input;
        const tableName = resolved.tableName;
        const columnName = resolved.columnName;
        const tableCheck = resolved.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
          isCodeMode,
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
            isCodeMode,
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
          distribution: (result.rows ?? []).map((r) => ({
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
