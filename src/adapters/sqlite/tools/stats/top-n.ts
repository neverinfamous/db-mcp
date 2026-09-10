import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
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
        const input = TopNSchema.parse(params);
        const queryParams: unknown[] = [];

        await validateColumnExists(adapter, input.table, input.column);

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        const order = (input.direction ?? input.orderDirection).toUpperCase();

        let columnList: string;
        let hint: string | undefined;

        if (input.selectColumns && input.selectColumns.length > 0) {
          // Explicit column selection — use as-is
          columnList = input.selectColumns
            .map((col) => quoteIdentifier(col))
            .join(", ");
        } else {
          // Auto-limit: exclude TEXT/BLOB columns likely to hold long content
          const tableInfo = await adapter.describeTable(input.table);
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
            "jsonb"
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
            const isRankCol = nameLower === input.column.toLowerCase();
            const isLongContent = LONG_CONTENT_PATTERNS.some(
              (p) =>
                nameLower === p ||
                nameLower.endsWith(`_${p}`) ||
                nameLower.startsWith(`${p}_`),
            );

            if (isText && !isRankCol && isLongContent) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${input.table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "INVALID_INPUT",
            );
          }

          if (excluded.length > 0 && included.length > 0) {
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
          column: input.column,
          direction: input.direction ?? input.orderDirection,
          count: result.rows?.length ?? 0,
          rows: result.rows?.map(row => {
            const newRow: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
                newRow[k] = `<Binary Data: ${v.byteLength ?? v.length} bytes>`;
              } else if (typeof v === 'string' && v.length > 256) {
                newRow[k] = v.substring(0, 256) + '... (truncated)';
              } else if (typeof v === 'object' && v !== null) {
                try {
                  const str = JSON.stringify(v);
                  if (str.length > 256) {
                    newRow[k] = str.substring(0, 256) + '... (truncated)';
                  } else {
                    newRow[k] = v;
                  }
                } catch {
                  newRow[k] = v;
                }
              } else {
                newRow[k] = v;
              }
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
