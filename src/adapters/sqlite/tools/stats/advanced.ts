import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  isNumericType,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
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
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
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
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = DistinctValuesSchema.parse(aliasedParams);

        const tableName = input.table ?? input.tableName;
        const columnName = input.column ?? input.columnName;

        if (tableName === undefined || tableName === null) throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null) throw new ValidationError("column is required");

        const tableCheck = await validateTableExists(adapter, tableName);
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
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          column: "columns",
          columnName: "columns",
          col: "columns",
          cols: "columns",
          columnNames: "columns",
          fields: "columns",
          field: "columns",
          selectColumns: "columns",
          selectColumn: "columns",
          returnColumns: "columns",
          select: "columns",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = SummaryStatsSchema.parse(aliasedParams);

        const tableName = input.table ?? input.tableName;
        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");

        const tableCheck = await validateTableExists(adapter, tableName);
        const table = formatStatTable(tableName, tableCheck);

        const pragmaQuery = tableCheck.schema
          ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
          : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
        const pragmaParams: unknown[] = tableCheck.schema
          ? [tableCheck.table, tableCheck.schema]
          : [tableCheck.table];
        let tableColumns: { name: string; type: string; hidden: number }[] = [];
        try {
          const pragmaRes = await adapter.executeReadQuery(
            pragmaQuery,
            pragmaParams,
          );
          tableColumns = (pragmaRes.rows ?? [])
            .map((r) => ({
              name: typeof r["name"] === "string" ? r["name"] : "",
              type: typeof r["type"] === "string" ? r["type"] : "",
              hidden: Number(r["hidden"] ?? 0),
            }))
            .filter((c) => c.name !== "");
        } catch {
          tableColumns = [];
        }
        if (tableColumns.length === 0) {
          try {
            const tableInfo = await adapter.describeTable(tableName);
            tableColumns = (tableInfo.columns ?? []).map((c) => ({
              name: c.name,
              type: c.type ?? "",
              hidden: 0,
            }));
          } catch {
            tableColumns = [];
          }
        }

        const columnTypeMap = new Map(
          tableColumns.map((c) => [
            c.name.toLowerCase(),
            { canonicalName: c.name, type: c.type.toLowerCase() },
          ]),
        );

        let resolvedCols: { outputName: string; sqlCol: string; type: string }[];
        if (input.columns !== undefined) {
          const validatedCols = await validateColumnsExist(
            adapter,
            tableName,
            input.columns,
          );
          resolvedCols = validatedCols.map((rawColName) => {
            const isRowid = ["rowid", "oid", "_rowid_"].includes(
              rawColName.toLowerCase(),
            );
            const matched = columnTypeMap.get(rawColName.toLowerCase());
            const canonicalName = matched?.canonicalName ?? rawColName;
            return {
              outputName: canonicalName,
              sqlCol: canonicalName,
              type: matched?.type ?? (isRowid ? "integer" : ""),
            };
          });
        } else {
          resolvedCols = tableColumns
            .filter((c) => c.hidden !== 1 && isNumericType(c.type))
            .map((c) => ({
              outputName: c.name,
              sqlCol: c.name,
              type: c.type.toLowerCase(),
            }));
        }

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );

        if (resolvedCols.length === 0) {
          return {
            success: true,
            table: tableName,
            summaries: [],
          };
        }

        // Cap columns to 100 to prevent SQLite "too many columns in result set" (5 output cols per input)
        if (resolvedCols.length > 100) {
          resolvedCols = resolvedCols.slice(0, 100);
        }

        const summaries: {
          column: string;
          count?: number;
          avg?: number | null;
          min?: number | null;
          max?: number | null;
          error?: string;
        }[] = [];

        const validColumns: {
          index: number;
          outputName: string;
          sqlCol: string;
          type: string;
        }[] = [];
        for (const [index, col] of resolvedCols.entries()) {
          if (isNumericType(col.type)) {
            validColumns.push({
              index,
              outputName: col.outputName,
              sqlCol: col.sqlCol,
              type: col.type,
            });
          }
        }

        const numericResults = new Map<
          number,
          {
            count: number;
            avg: number | null;
            min: number | null;
            max: number | null;
          }
        >();

        if (validColumns.length > 0) {
          const selectParts = validColumns.map((col, i) => {
            const qc = quoteSingleIdentifier(col.sqlCol);
            const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
            const finiteExpr = `CASE WHEN ${numCheck} THEN ${qc} END`;
            const scaledExpr = `CASE WHEN ${numCheck} THEN ${qc} / 4294967296.0 END`;
            return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as nonnum_${i}, CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) ELSE AVG(${scaledExpr}) * 4294967296.0 END as avg_${i}, MIN(${finiteExpr}) as min_${i}, MAX(${finiteExpr}) as max_${i}`;
          });

          let sql = `SELECT ${selectParts.join(", ")} FROM ${table}`;
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
          }

          const result = await adapter.executeReadQuery(sql, queryParams);
          const row = result.rows?.[0] ?? {};

          const toNumberOrNull = (val: unknown): number | null => {
            if (val === null || val === undefined) return null;
            if (typeof val === "number") return Number.isFinite(val) ? val : null;
            const num = Number(val);
            return Number.isFinite(num) ? num : null;
          };

          for (const [i, col] of validColumns.entries()) {
            const count = Number(row[`cnt_${i}`] ?? 0);
            const nonnumCount = Number(row[`nonnum_${i}`] ?? 0);
            const isDynamicType = col.type === "" || col.type === "any";
            if (isDynamicType && count === 0 && nonnumCount > 0) {
              continue;
            }
            const avg = row[`avg_${i}`];
            const min = row[`min_${i}`];
            const max = row[`max_${i}`];

            numericResults.set(col.index, {
              count,
              avg: toNumberOrNull(avg),
              min: toNumberOrNull(min),
              max: toNumberOrNull(max),
            });
          }
        }

        for (const [index, col] of resolvedCols.entries()) {
          const numRes = numericResults.get(index);
          if (numRes !== undefined) {
            summaries.push({
              column: col.outputName,
              ...numRes,
            });
          } else if (input.columns !== undefined) {
            summaries.push({ column: col.outputName, error: "Not numeric" });
          }
        }

        return {
          success: true,
          table: tableName,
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
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = FrequencySchema.parse(aliasedParams);

        const tableName = input.table ?? input.tableName;
        const columnName = input.column ?? input.columnName;

        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null)
          throw new ValidationError("column is required");

        const tableCheck = await validateTableExists(adapter, tableName);
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);

        let sql = `SELECT ${column} as value, COUNT(*) as frequency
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
        sql += ` GROUP BY ${column} ORDER BY frequency DESC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctValues = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          column: columnName,
          distinctValues: distinctValues,
          distribution: result.rows?.map((r) => ({
            value: formatCellValue(r["value"]),
            frequency: Number(r["frequency"]),
          })),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

