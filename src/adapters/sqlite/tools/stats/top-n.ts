import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  validateColumnsExist,
  formatCellValue,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliases } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsTopNOutputSchema,
  TopNSchema,
} from "../../schemas/stats.js";

/**
 * Top N values
 */
export function createTopNTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_top_n",
    description: "Get top N values from a column.",
    group: "stats",
    inputSchema: TopNSchema,
    outputSchema: StatsTopNOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Top N Values"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = TopNSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const tableName = input.table ?? input.tableName;
        const columnName = input.column ?? input.columnName;

        if (tableName === undefined || tableName === null) throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null) throw new ValidationError("column is required");

        await validateColumnExists(adapter, tableName, columnName);
        if (input.selectColumns && input.selectColumns.length > 0) {
          const colsToValidate = input.selectColumns.filter(c => c !== "*");
          if (colsToValidate.length > 0) {
            await validateColumnsExist(adapter, tableName, colsToValidate);
          }
        }

        const table = quoteIdentifier(tableName);
        const column = quoteIdentifier(columnName);
        const order = (input.direction ?? input.orderDirection).toUpperCase();

        let columnList: string;
        let hint: string | undefined;

        if (input.selectColumns && input.selectColumns.length > 0) {
          // Explicit column selection — use as-is
          columnList = input.selectColumns
            .map((col) => (col === "*" ? "*" : quoteIdentifier(col)))
            .join(", ");
        } else {
          // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
          const tableInfo = await adapter.describeTable(tableName);
          const TEXT_TYPES = new Set([
            "text",
            "blob",
            "clob",
            "varchar",
            "nvarchar",
            "char",
            "json",
            "jsonb",
          ]);
          const LONG_CONTENT_PATTERNS = [
            "description",
            "body",
            "bio",
            "content",
            "notes",
            "summary",
            "comment",
            "details",
            "html",
            "markdown",
            "text",
            "message",
            "payload",
            "raw",
            "data",
            "log",
            "blob",
            "doc",
            "json",
            "jsonb",
            "embedding",
            "vector",
            "metadata"
          ];
          const cols = tableInfo.columns ?? [];
          const excluded: string[] = [];
          const included: string[] = [];

          for (const c of cols) {
            const typeLower = (c.type ?? "").toLowerCase();
            const nameLower = c.name.toLowerCase();
            const isText = [...TEXT_TYPES].some(
              (t) => typeLower === t || typeLower.startsWith(t),
            );
            const isRankCol = nameLower === columnName.toLowerCase();
            const isLongContent = LONG_CONTENT_PATTERNS.some(
              (p) =>
                nameLower === p ||
                nameLower.endsWith(`_${p}`) ||
                nameLower.startsWith(`${p}_`),
            ) || typeLower === "blob" || typeLower === "clob";

            if (isText && !isRankCol && isLongContent) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${tableName}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "VALIDATION_ERROR",
            );
          }

          if (excluded.length > 0) {
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${tableName}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
                "VALIDATION_ERROR"
              );
            }
            columnList = included
              .map((col) => quoteIdentifier(col))
              .join(", ");
            hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
          } else {
            columnList = "*";
          }
        }

        let sql = `SELECT ${columnList} FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` ORDER BY ${column} ${order} LIMIT ${input.n}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          column: columnName,
          direction: input.direction ?? input.orderDirection,
          count: result.rows?.length ?? 0,
          rows: result.rows?.map(row => {
            const newRow: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              newRow[k] = formatCellValue(v);
            }
            return newRow;
          }),
        };
        if (hint) {
          response["hint"] = hint;
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
