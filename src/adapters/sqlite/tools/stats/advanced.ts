import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  validateTableExists,
  isNumericType,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
/**
 * Advanced Statistics Tools
 *
 * Analytical tools: correlation, top-N, distinct values, summary stats, frequency.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliases } from "../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsDistinctOutputSchema,
  StatsSummaryOutputSchema,
  StatsFrequencyOutputSchema,
} from "../../schemas/stats.js";
import {
  DistinctValuesSchema,
  SummaryStatsSchema,
  FrequencySchema,
} from "../../schemas/stats.js";

export { createCorrelationTool } from "./correlation.js";
export { createTopNTool } from "./top-n.js";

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
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          columnName: "column",
          col: "column",
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        const input = DistinctValuesSchema.parse(aliasedParams);

        const tableName = input.table ?? input.tableName;
        const columnName = input.column ?? input.columnName;

        if (tableName === undefined || tableName === null) throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null) throw new ValidationError("column is required");

        const tableCheck = await validateTableExists(adapter, tableName);

        const colParsed = parseTableReference(columnName);
        const rawColName =
          colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
            ? colParsed.table
            : unquoteIdentifier(columnName);

        if (!["rowid", "oid", "_rowid_"].includes(rawColName.toLowerCase())) {
          await validateColumnExists(adapter, tableName, columnName);
        }

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);

        let sql = `SELECT DISTINCT ${column} as value FROM ${table}`;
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
        sql += ` ORDER BY ${column} ASC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctCount = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        const rawValues = result.rows?.map((r) => formatCellValue(r["value"])) ?? [];

        return {
          success: true,
          column: columnName,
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
 * Summary statistics for all numeric columns
 */
export function createSummaryStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_summary",
    description: "Get summary statistics for multiple columns at once.",
    group: "stats",
    inputSchema: SummaryStatsSchema,
    outputSchema: StatsSummaryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Summary Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
        });
        const input = SummaryStatsSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const table = quoteIdentifier(input.table);

        await validateTableExists(adapter, input.table);

        const tableInfo = await adapter.describeTable(input.table);
        const columnTypeMap = new Map(
          (tableInfo.columns ?? []).map((c) => [
            c.name.toLowerCase(),
            (c.type ?? "").toLowerCase(),
          ]),
        );

        let columns: string[];
        if (input.columns !== undefined) {
          for (const col of input.columns) {
            quoteIdentifier(col);
            if (!columnTypeMap.has(col.toLowerCase())) {
              throw new ResourceNotFoundError(
                `Column '${col}' not found in table '${input.table}'`,
                "COLUMN_NOT_FOUND",
                {
                  suggestion:
                    "Column not found. Use sqlite_describe_table to see available columns.",
                  resourceType: "column",
                  resourceName: col,
                },
              );
            }
          }
          columns = input.columns;
        } else {
          columns = (tableInfo.columns ?? [])
            .filter((c) => isNumericType(c.type ?? ""))
            .map((c) => c.name);
        }

        if (columns.length === 0) {
          return {
            success: true,
            table: input.table,
            summaries: [],
          };
        }

        // Cap columns to 100 to prevent SQLite "too many columns in result set" (4 output cols per input)
        if (columns.length > 100) {
          columns = columns.slice(0, 100);
        }

        const summaries: {
          column: string;
          count?: number;
          avg?: number | null;
          min?: number | null;
          max?: number | null;
          error?: string;
        }[] = [];

        const validColumns: string[] = [];
        for (const col of columns) {
          const colType = columnTypeMap.get(col.toLowerCase()) ?? "";
          if (!isNumericType(colType)) {
            summaries.push({ column: col, error: "Not numeric" });
          } else {
            validColumns.push(col);
          }
        }

        if (validColumns.length > 0) {
          const selectParts = validColumns.map((col, i) => {
            const qc = quoteIdentifier(col);
            const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
            return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, AVG(CASE WHEN ${numCheck} THEN ${qc} END) as avg_${i}, MIN(CASE WHEN ${numCheck} THEN ${qc} END) as min_${i}, MAX(CASE WHEN ${numCheck} THEN ${qc} END) as max_${i}`;
          });

          let sql = `SELECT ${selectParts.join(", ")} FROM ${table}`;
          if (input.conditions || input.whereClause) {
            const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
            if (whereSql !== "") {
              sql += ` WHERE ${whereSql}`;
              queryParams.push(...whereParams);
            }
          }

            const result = await adapter.executeReadQuery(sql, queryParams);
            const row = result.rows?.[0] ?? {};

            for (const [i, col] of validColumns.entries()) {
              const count = Number(row[`cnt_${i}`] ?? 0);
              const avg = row[`avg_${i}`];
              const min = row[`min_${i}`];
              const max = row[`max_${i}`];

              const toNumberOrNull = (val: unknown): number | null => {
                if (val === null || val === undefined) return null;
                if (typeof val === "number") return Number.isFinite(val) ? val : null;
                const num = Number(val);
                return Number.isFinite(num) ? num : null;
              };

              summaries.push({
                column: col,
                count,
                avg: toNumberOrNull(avg),
                min: toNumberOrNull(min),
                max: toNumberOrNull(max),
              });
            }
        }

        return {
          success: true,
          table: input.table,
          summaries,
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
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = FrequencySchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.column);
        const column = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(input.column));

        let sql = `SELECT ${column} as value, COUNT(*) as frequency
                  FROM ${table}`;
        let whereSqlStr = "";
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            whereSqlStr = ` WHERE ${whereSql}`;
            sql += whereSqlStr;
            queryParams.push(...whereParams);
          }
        }
        sql += ` GROUP BY ${column} ORDER BY frequency DESC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctValues = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          column: input.column,
          distinctValues: distinctValues,
          distribution: result.rows?.map((r) => ({
            value: formatCellValue(r["value"]),
            frequency: Number(r["frequency"])
          })),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

