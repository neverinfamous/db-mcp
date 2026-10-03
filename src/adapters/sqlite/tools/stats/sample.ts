import { buildWhereClause } from "../../../../utils/where-clause.js";
import { formatCellValue } from "./helpers.js";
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
import { resolveAliases } from "../../types.js";
import {
  StatsSampleOutputSchema,
  StatsSampleSchema,
} from "../../schemas/stats.js";

/** Hard cap for sample size to prevent excessive memory usage */
const MAX_SAMPLE_SIZE = 50;

/**
 * Random sample
 */
export function createSampleTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_sample",
    description:
      "Get a random sample of rows for exploratory analysis. Uses ORDER BY RANDOM() which is O(N) — may be slow on very large tables (>1M rows).",
    group: "stats",
    inputSchema: StatsSampleSchema,
    outputSchema: StatsSampleOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Random Sample"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, { tableName: "table" });
        const input = StatsSampleSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];
        const effectiveSize = Math.min(input.sampleSize, MAX_SAMPLE_SIZE);

        const table = quoteIdentifier(input.table);

        // Build column list
        let columnList = "*";
        let hint: string | undefined;
        if (input.selectColumns && input.selectColumns.length > 0) {
          columnList = input.selectColumns
            .map((c) => (c === "*" ? "*" : quoteIdentifier(c)))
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
            "jsonb",
            "embedding",
            "vector"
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
            const isLongContent = LONG_CONTENT_PATTERNS.some(
              (p) =>
                nameLower === p ||
                nameLower.endsWith(`_${p}`) ||
                nameLower.startsWith(`${p}_`),
            );

            if (isText && isLongContent) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${input.table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "VALIDATION_ERROR",
            );
          }

          if (excluded.length > 0) {
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${input.table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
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
        
        if (effectiveSize < input.sampleSize) {
          const capHint = `Requested sample size ${input.sampleSize} was capped at maximum allowed limit of ${MAX_SAMPLE_SIZE}.`;
          hint = hint ? `${hint} ${capHint}` : capHint;
        }

        // Get total row count for context
        let countSql = `SELECT COUNT(*) as total FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            countSql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
        const totalRows = (countResult.rows?.[0]?.["total"] as number) ?? 0;

        // Get random sample
        let sql = `SELECT ${columnList} FROM ${table}`;
        const queryParams2: unknown[] = [];
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams2.push(...whereParams);
          }
        }
        sql += ` ORDER BY RANDOM() LIMIT ${effectiveSize}`;

        const result = await adapter.executeReadQuery(sql, queryParams2);

        const response: Record<string, unknown> = {
          success: true,
          table: input.table,
          sampleSize: result.rows?.length ?? 0,
          totalRows,
          rows: result.rows?.map((row) => {
            const formattedRow: Record<string, unknown> = {};
            for (const key in row) {
              formattedRow[key] = formatCellValue(row[key]);
            }
            return formattedRow;
          }) ?? [],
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
