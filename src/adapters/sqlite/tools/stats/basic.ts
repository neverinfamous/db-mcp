import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  VALID_STAT_TYPES,
  formatCellValue,
} from "./helpers.js";
/**
 * Basic Statistics Tools
 *
 * Core statistical tools: basic stats, count, group-by, histogram, percentile.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliases } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsBasicOutputSchema,
  StatsCountOutputSchema,
  StatsGroupByOutputSchema,
} from "../../schemas/stats.js";
import {
  BasicStatsSchema,
  StatsCountSchema,
  GroupByStatsSchema,
} from "../../schemas/stats.js";

/**
 * Basic statistics (sum, avg, min, max, stdev)
 */
export function createBasicStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_basic",
    description:
      "Get basic statistics (count, sum, avg, min, max) for a numeric column.",
    group: "stats",
    inputSchema: BasicStatsSchema,
    outputSchema: StatsBasicOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Basic Statistics"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = BasicStatsSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const column = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(input.column));

        let sql = `SELECT
                  COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as count,
                  SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as sum,
                  AVG(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as avg,
                  MIN(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as min,
                  MAX(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as max
              FROM ${table}`;

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        const row = result.rows?.[0];

        const toNumberOrNull = (val: unknown): number | null => {
          if (val === null || val === undefined) return null;
          if (typeof val === "number") return Number.isFinite(val) ? val : null;
          const num = Number(val);
          return Number.isFinite(num) ? num : null;
        };

        const minVal = toNumberOrNull(row?.["min"]);
        const maxVal = toNumberOrNull(row?.["max"]);
        const rangeValRaw = minVal !== null && maxVal !== null ? maxVal - minVal : null;
        const rangeVal = rangeValRaw !== null && Number.isFinite(rangeValRaw) ? rangeValRaw : null;

        return {
          success: true,
          column: input.column,
          stats: {
            count: Number(row?.["count"] ?? 0),
            sum: toNumberOrNull(row?.["sum"]),
            avg: toNumberOrNull(row?.["avg"]),
            min: minVal,
            max: maxVal,
            range: rangeVal,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Count rows
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_count",
    description: "Count rows, optionally distinct values in a column.",
    group: "stats",
    inputSchema: StatsCountSchema,
    outputSchema: StatsCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = StatsCountSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const tableCheck = await validateTableExists(adapter, input.table);
        if (input.column && input.column !== "*") {
          await validateColumnExists(adapter, input.table, input.column);
        }

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        if (input.distinct && (input.column === undefined || input.column === null || input.column === "*")) {
          throw new ValidationError(
            "Distinct count requires a specific column name to be specified (cannot use *)",
            "VALIDATION_ERROR",
            { suggestion: "Provide a specific column name when distinct is true" }
          );
        }

        let countExpr: string;
        if (input.column !== undefined && input.column !== null && input.column !== "*") {
          const colParsed = parseTableReference(input.column);
          const colIdentifier = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
            ? quoteSingleIdentifier(colParsed.table)
            : quoteSingleIdentifier(unquoteIdentifier(input.column));
          countExpr = input.distinct
            ? `COUNT(DISTINCT ${colIdentifier})`
            : `COUNT(${colIdentifier})`;
        } else {
          countExpr = "COUNT(*)";
        }

        let sql = `SELECT ${countExpr} as count FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          count: Number(result.rows?.[0]?.["count"] ?? 0),
          distinct: input.distinct,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Group by with aggregation
 */
export function createGroupByStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_group_by",
    description: "Aggregate statistics grouped by a column.",
    group: "stats",
    inputSchema: GroupByStatsSchema,
    outputSchema: StatsGroupByOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group By Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          valueColumn: "column",
          groupByColumn: "groupBy",
          statistic: "stat",
        });
        const input = GroupByStatsSchema.parse(aliasedParams);
        
        const tableName = input.table ?? input.tableName;
        const rawValueCol = input.valueColumn ?? input.column;
        const groupByCol = input.groupByColumn ?? input.groupBy;
        const rawStat = input.stat ?? input.statistic ?? "count";
        const statType = rawStat.toLowerCase();
        
        const valueCol = ((rawValueCol === undefined || rawValueCol === null) && statType === "count") ? "*" : rawValueCol;
        
        if (tableName === undefined || tableName === null) throw new ValidationError("table (or tableName) is required");
        if (valueCol === undefined || valueCol === null) throw new ValidationError("valueColumn (or column) is required");
        if (groupByCol === undefined || groupByCol === null) throw new ValidationError("groupByColumn (or groupBy) is required");

        const queryParams: unknown[] = [];

        // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
        if (
          !VALID_STAT_TYPES.includes(
            statType as (typeof VALID_STAT_TYPES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid stat '${input.stat}'. Must be one of: ${VALID_STAT_TYPES.join(", ")}`,
          );
        }

        const tableCheck = await validateTableExists(adapter, tableName);
        const colsToValidate = [groupByCol];
        if (valueCol !== "*") {
          colsToValidate.push(valueCol);
        }
        await validateColumnsExist(adapter, tableName, colsToValidate);

        if (statType !== "count") {
          if (valueCol === "*") {
            throw new ValidationError(
              `Statistic '${statType}' requires a specific valueColumn to be specified (cannot use *)`,
              "VALIDATION_ERROR",
              { suggestion: "Provide a specific numeric column name when using statistics other than 'count'" }
            );
          }
          await validateNumericColumn(adapter, tableName, valueCol);
        }

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const formatCol = (colStr: string): string => {
          if (colStr === "*") return "*";
          const parsed = parseTableReference(colStr);
          if (parsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()) {
            return quoteSingleIdentifier(parsed.table);
          }
          return quoteSingleIdentifier(unquoteIdentifier(colStr));
        };

        const valueColumn = formatCol(valueCol);
        const groupByColumn = formatCol(groupByCol);

        const statFunc = statType.toUpperCase();
        const orderCol =
          input.orderBy === "value" ? "_mcp_stat_value" : groupByColumn;

        let sql = `SELECT ${groupByColumn}, `;
        if (statType !== "count") {
          sql += `${statFunc}(CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} END) as _mcp_stat_value`;
        } else {
          sql += `${statFunc}(${valueColumn}) as _mcp_stat_value`;
        }
        sql += `\n                  FROM ${table}`;

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const orderDirection = input.orderDirection === "asc" ? "ASC" : "DESC";
        sql += ` GROUP BY ${groupByColumn} ORDER BY ${orderCol} ${orderDirection} LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const formattedResults = result.rows?.map(row => {
          const formatted: Record<string, unknown> = {};
          for (const key in row) {
            formatted[key] = formatCellValue(row[key]);
          }
          return formatted;
        }) ?? [];

        return {
          success: true,
          statistic: statType,
          rowCount: result.rows?.length ?? 0,
          results: formattedResults,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createHistogramTool } from "./histogram.js";
export { createPercentileTool } from "./percentile.js";
export { createSampleTool } from "./sample.js";
