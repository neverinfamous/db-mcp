import { ReadQuerySchema, ReadQueryOutputSchema } from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { buildProgressContext } from "../../../../utils/progress-utils.js";
import { streamResultRows } from "../../../../utils/stream-utils.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import {
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  validateQuery,
  validateReadOnlySpatialFunctions,
} from "../../../query-validation.js";
import { parseLeadingStatement } from "./sql-ast.js";

/**
 * Execute a read-only SQL query
 */
export function createReadQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_read_query",
    description:
      "Execute a SELECT query on the SQLite database. Returns rows as JSON. Use parameter binding for safety.",
    group: "core",
    inputSchema: ReadQuerySchema,
    outputSchema: ReadQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: { ...readOnly("Read Query"), idempotentHint: true },
    handler: async (params: unknown, _context: RequestContext) => {
      let input: {
        query: string;
        params?: unknown[] | Record<string, unknown> | undefined;
        cursor?: string | undefined;
        stream?: boolean | undefined;
        chunkSize?: number | undefined;
        limit?: number | undefined;
      };
      try {
        input = ReadQuerySchema.parse(
          resolveAliases(params, {
            sql: "query",
            statement: "query",
            parameters: "params",
            values: "params",
            args: "params",
            queryParams: "params",
            query_params: "params",
            maxRows: "limit",
            max_rows: "limit",
            maxResults: "limit",
            max_results: "limit",
            chunk_size: "chunkSize",
          }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowCount: 0,
          rows: [],
        };
      }

      // Reject empty queries
      const trimmedQuery = input.query.trim();
      if (trimmedQuery.length === 0) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement.",
            ),
          ),
          rowCount: 0,
          rows: [],
        };
      }

      // Strip comments before analyzing statement type
      const sqlWithoutComments = stripSqlComments(trimmedQuery)
        .replace(/^[;\s]+/, "")
        .trim();

      if (sqlWithoutComments.length === 0) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement.",
            ),
          ),
          rowCount: 0,
          rows: [],
        };
      }

      // Validate statement type: only allow SELECT/PRAGMA/EXPLAIN/WITH
      const cleanUpper = sqlWithoutComments.toUpperCase();
      const allowedPrefixes = ["SELECT", "PRAGMA", "EXPLAIN", "WITH", "VALUES"];
      const rejectedPrefixes = [
        "INSERT",
        "UPDATE",
        "DELETE",
        "REPLACE",
        "CREATE",
        "ALTER",
        "DROP",
        "TRUNCATE",
        "VACUUM",
        "REINDEX",
        "ANALYZE",
        "ATTACH",
        "DETACH",
      ];

      // Block mutating PRAGMAs while allowing read-only introspection PRAGMAs
      if (/^PRAGMA\b/i.test(sqlWithoutComments)) {
        const readOnlyPragmas = new Set([
          "table_info",
          "table_xinfo",
          "table_list",
          "index_list",
          "index_info",
          "index_xinfo",
          "foreign_key_list",
          "foreign_key_check",
          "collation_list",
          "database_list",
          "compile_options",
          "function_list",
          "module_list",
          "pragma_list",
          "data_version",
          "integrity_check",
          "quick_check",
          "page_count",
          "page_size",
          "schema_version",
          "user_version",
          "freelist_count",
          "max_page_count",
          "journal_mode",
          "synchronous",
          "locking_mode",
          "encoding",
          "application_id",
          "auto_vacuum",
          "cache_size",
          "foreign_keys",
          "wal_autocheckpoint",
          "secure_delete",
          "busy_timeout",
          "mmap_size",
          "temp_store",
        ]);
        const readOnlyPragmaFunctions = new Set([
          "table_info",
          "table_xinfo",
          "table_list",
          "index_list",
          "index_info",
          "index_xinfo",
          "foreign_key_list",
          "foreign_key_check",
          "collation_list",
          "database_list",
          "compile_options",
          "function_list",
          "module_list",
          "pragma_list",
          "integrity_check",
          "quick_check",
        ]);

        // Assignment form (PRAGMA [schema.]name = ...) is always mutating
        if (
          /^PRAGMA\s+(?:(?:[a-zA-Z_0-9_]+|["'`[][^"'`\]]+["'`\]])\s*\.\s*)?(?:[a-zA-Z_0-9_]+|["'`[][^"'`\]]+["'`\]])\s*=/i.test(
            sqlWithoutComments,
          )
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Mutating PRAGMA not allowed in sqlite_read_query. Use admin tools to change database settings.",
              ),
            ),
            rowCount: 0,
            rows: [],
          };
        }

        const match =
          /^PRAGMA\s+(?:(?:[a-zA-Z_0-9_]+|["'`[][^"'`\]]+["'`\]])\s*\.\s*)?(?:([a-zA-Z_0-9_]+)|["'`[]([^"'`\]]+)["'`\]])(\s*\()?/i.exec(
            sqlWithoutComments,
          );
        if (match) {
          const pragmaName = (match[1] ?? match[2] ?? "").toLowerCase();
          const hasParenCall = Boolean(match[3]);
          if (!readOnlyPragmas.has(pragmaName)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `PRAGMA ${pragmaName} is not allowed in sqlite_read_query. Only read-only PRAGMAs are permitted. Use admin tools to change database settings.`,
                ),
              ),
              rowCount: 0,
              rows: [],
            };
          }
          if (hasParenCall && !readOnlyPragmaFunctions.has(pragmaName)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Mutating PRAGMA '${pragmaName}' is blocked in sqlite_read_query. Use admin tools to change database settings.`,
                ),
              ),
              rowCount: 0,
              rows: [],
            };
          }
        } else {
          // Unrecognized PRAGMA syntax
          return {
            ...formatHandlerError(
              new ValidationError(
                "Invalid PRAGMA format in sqlite_read_query.",
              ),
            ),
            rowCount: 0,
            rows: [],
          };
        }
      }

      let isAllowed = false;
      const mainStmtAfterWith = /^WITH\b/.test(cleanUpper)
        ? extractMainStatementAfterWith(sqlWithoutComments)?.toUpperCase() ?? null
        : null;

      // Attempt to parse the AST to deterministically identify SELECT/PRAGMA/EXPLAIN/WITH statements
      try {
        const stmt = parseLeadingStatement(sqlWithoutComments);
        if (stmt?.variant !== undefined) {
          const variant = stmt.variant.toLowerCase();
          if (variant === "select" || variant === "pragma" || variant === "values") {
            isAllowed = true;
          }
        }
      } catch {
        // Fallback to string-walking heuristic if parser fails (e.g., modern SQLite syntax)
      }

      if (!isAllowed) {
        isAllowed = allowedPrefixes.some((p) => new RegExp(`^${p}\\b`).test(cleanUpper));

        // CTE safety: WITH can prefix writes (WITH ... INSERT/UPDATE/DELETE).
        // Only allow WITH when the main statement after CTEs is SELECT, EXPLAIN, or VALUES.
        if (isAllowed && /^WITH\b/.test(cleanUpper)) {
          if (
            mainStmtAfterWith === null ||
            (!/^SELECT\b/.test(mainStmtAfterWith) &&
              !/^EXPLAIN\b/.test(mainStmtAfterWith) &&
              !/^VALUES\b/.test(mainStmtAfterWith))
          ) {
            isAllowed = false;
          }
        }
      }

      if (!isAllowed) {
        const checkTarget = mainStmtAfterWith ?? cleanUpper;
        const rejectedPrefix = rejectedPrefixes.find((p) =>
          new RegExp(`^${p}\\b`).test(checkTarget),
        );
        const message = rejectedPrefix
          ? `Statement type not allowed: ${rejectedPrefix} is not a SELECT query. Use sqlite_write_query for INSERT, UPDATE, or DELETE, or appropriate admin tools for DDL.`
          : "Statement type not allowed in sqlite_read_query. Only SELECT, PRAGMA, EXPLAIN, or WITH statements are permitted.";
        return {
          ...formatHandlerError(
            new ValidationError(message, "VALIDATION_ERROR", {
              suggestion:
                "Check your query syntax. For DML or DDL operations, use sqlite_write_query or appropriate admin tools.",
              details: {},
            }),
          ),
          rowCount: 0,
          rows: [],
        };
      }

      try {
        // Normalize: strip comments safely, then strip trailing whitespace and semicolons
        let finalQuery = stripSqlComments(input.query)
          .replace(/^[;\s]+/, "")
          .trim();
        while (finalQuery.endsWith(";") || finalQuery.endsWith(" ") || finalQuery.endsWith("\n") || finalQuery.endsWith("\r") || finalQuery.endsWith("\t")) {
            finalQuery = finalQuery.replace(/[\s;]+$/, "");
        }

        // Pre-validate the unwrapped query so stacked statements (e.g., SELECT 1; VALUES (2))
        // and mutating SpatiaLite functions are caught before subquery wrapping.
        validateQuery(finalQuery, true);
        validateReadOnlySpatialFunctions(finalQuery);

        if (!hasBalancedParentheses(finalQuery)) {
          throw new ValidationError(
            "Invalid query: unbalanced parentheses or unclosed literal in SQL query",
            "VALIDATION_ERROR",
            { details: { sql: finalQuery } },
          );
        }

        let offset = 0;
        if (input.cursor) {
          try {
            const cursorData: unknown = JSON.parse(
              Buffer.from(input.cursor, "base64").toString("utf8"),
            );
            if (typeof cursorData === "object" && cursorData !== null && "offset" in cursorData && typeof cursorData.offset === "number" && Number.isSafeInteger(cursorData.offset) && cursorData.offset >= 0) {
                offset = cursorData.offset;
            } else {
                throw new Error("Invalid cursor format");
            }
          } catch {
            return {
              ...formatHandlerError(
                new ValidationError(
                  "Invalid cursor format",
                  "VALIDATION_ERROR",
                  {
                    suggestion:
                      "Use the nextCursor value returned from a previous query.",
                    details: {},
                  },
                ),
              ),
              rowCount: 0,
              rows: [],
            };
          }
        }

        // Inject a safety limit to prevent OOM or event loop blocking
        // on massive tables, especially critical for the WASM backend.
        // Only apply to SELECT/WITH/VALUES — PRAGMA and EXPLAIN don't support LIMIT.
        const isLimitable =
          cleanUpper.startsWith("SELECT") ||
          cleanUpper.startsWith("WITH") ||
          cleanUpper.startsWith("VALUES");

        const limit = input.limit ?? 50;

        if (isLimitable) {
          // Wrap in a subquery to strictly enforce the limit.
          // This safely allows the inner query to have its own LIMIT, ORDER BY, or comments.
          // Modern SQLite (3.8.3+) natively supports CTEs inside subqueries.
          finalQuery = `SELECT * FROM (\n${finalQuery}\n) LIMIT ${limit}`;

          if (offset > 0) {
            finalQuery = `${finalQuery} OFFSET ${offset}`;
          }
        }

        const result = await adapter.executeReadQuery(finalQuery, input.params);

        let nextCursor: string | undefined;
        // If we got exactly 50 rows, there might be more. The user can paginate.
        if (isLimitable && result.rows?.length === limit) {
          const nextOffset = offset + limit;
          nextCursor = Buffer.from(
            JSON.stringify({ offset: nextOffset }),
          ).toString("base64");
        }

        // Handle streaming if requested and a progressToken is available
        // Note: Code Mode explicitly degrades gracefully to full buffering.
        if (input.stream && !_context.isCodeMode) {
          const progressCtx = buildProgressContext(_context);
          if (progressCtx) {
            const chunksEmitted = await streamResultRows(
              progressCtx,
              result.rows ?? [],
              input.chunkSize,
            );
            return {
              success: true,
              rowCount: result.rows?.length ?? 0,
              nextCursor,
              executionTimeMs: result.executionTimeMs,
              streamed: true,
              chunksEmitted,
            };
          }
          // Fall back to returning all rows if progress token isn't available
        }

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows,
          nextCursor,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowCount: 0,
          rows: [],
        };
      }
    },
  };
}
