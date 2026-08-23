import { ReadQuerySchema, ReadQueryOutputSchema } from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { buildProgressContext } from "../../../../utils/progress-utils.js";
import { streamResultRows } from "../../../../utils/stream-utils.js";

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
        params?: unknown[] | undefined;
        cursor?: string | undefined;
        stream?: boolean | undefined;
        chunkSize?: number | undefined;
      };
      try {
        input = ReadQuerySchema.parse(resolveAliases(params, { sql: "query" }));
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

      // Validate statement type: only allow SELECT/PRAGMA/EXPLAIN/WITH
      const trimmedUpper = trimmedQuery.toUpperCase();
      const allowedPrefixes = ["SELECT", "PRAGMA", "EXPLAIN", "WITH"];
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
      if (trimmedUpper.startsWith("PRAGMA")) {
        // Strip comments before checking to prevent bypass
        const sqlWithoutComments = trimmedQuery
          .replace(/--.*$/gm, "")
          .replace(/\/\*[\s\S]*?\*\//g, "");
        // Assignment form (PRAGMA [schema.]name = ...) is always mutating
        if (/^PRAGMA\s+(?:\w+\.)?\w+\s*=/i.test(sqlWithoutComments.trim())) {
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

        // For function-call form PRAGMA [schema.]name(...), only allow known read-only PRAGMAs
        const pragmaMatch = /^PRAGMA\s+(?:\w+\.)?(\w+)\s*\(/i.exec(
          trimmedQuery,
        );
        if (pragmaMatch) {
          const pragmaName = (pragmaMatch[1] ?? "").toLowerCase();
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
            "integrity_check",
            "quick_check",
          ]);
          if (!readOnlyPragmas.has(pragmaName)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `PRAGMA ${pragmaName}(...) is not allowed in sqlite_read_query. Only read-only PRAGMAs are permitted. Use admin tools to change database settings.`,
                ),
              ),
              rowCount: 0,
              rows: [],
            };
          }
        }
      }

      let isAllowed = allowedPrefixes.some((p) => trimmedUpper.startsWith(p));

      // CTE safety: WITH can prefix writes (WITH ... INSERT/UPDATE/DELETE).
      // Only allow WITH when the main statement after CTEs is SELECT or EXPLAIN.
      if (isAllowed && trimmedUpper.startsWith("WITH")) {
        // Walk past WITH [RECURSIVE] and each CTE definition to find the main statement.
        let i = 4; // skip "WITH"
        // Skip whitespace
        while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? "")) i++;
        // Skip optional RECURSIVE
        if (trimmedUpper.startsWith("RECURSIVE", i)) i += 9;

        // Parse each CTE: name [(cols)] AS (body) [, ...]
        let foundMain = false;
        while (i < trimmedUpper.length) {
          // Skip whitespace before CTE name
          while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? ""))
            i++;
          // Skip CTE name (identifier or quoted)
          while (
            i < trimmedUpper.length &&
            /[A-Z0-9_]/i.test(trimmedQuery[i] ?? "")
          )
            i++;
          // Skip whitespace
          while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? ""))
            i++;
          // Optional column list in parens
          if (trimmedQuery[i] === "(") {
            let d = 0;
            while (i < trimmedQuery.length) {
              if (trimmedQuery[i] === "(") d++;
              else if (trimmedQuery[i] === ")") {
                d--;
                if (d === 0) {
                  i++;
                  break;
                }
              }
              i++;
            }
          }
          // Skip whitespace before AS
          while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? ""))
            i++;
          // Expect AS keyword
          if (!trimmedUpper.startsWith("AS", i)) break;
          i += 2;
          // Skip whitespace before CTE body
          while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? ""))
            i++;
          // Skip CTE body (balanced parens)
          if (trimmedQuery[i] === "(") {
            let d = 0;
            while (i < trimmedQuery.length) {
              if (trimmedQuery[i] === "(") d++;
              else if (trimmedQuery[i] === ")") {
                d--;
                if (d === 0) {
                  i++;
                  break;
                }
              }
              i++;
            }
          }
          // Skip whitespace after CTE body
          while (i < trimmedUpper.length && /\s/.test(trimmedUpper[i] ?? ""))
            i++;
          // Another CTE?
          if (trimmedQuery[i] === ",") {
            i++;
            continue;
          }
          // No more CTEs — remainder is the main statement
          foundMain = true;
          break;
        }

        if (!foundMain) {
          isAllowed = false;
        } else {
          const mainStmt = trimmedUpper.slice(i).trim();
          if (
            !mainStmt.startsWith("SELECT") &&
            !mainStmt.startsWith("EXPLAIN")
          ) {
            isAllowed = false;
          }
        }
      }

      if (!isAllowed) {
        const rejectedPrefix = rejectedPrefixes.find((p) =>
          trimmedUpper.startsWith(p),
        );
        const message = rejectedPrefix
          ? `Statement type not allowed: ${rejectedPrefix} is not a SELECT query. Use sqlite_write_query for INSERT/UPDATE/DELETE, or appropriate admin tools for DDL.`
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
        // Normalize: strip trailing whitespace and semicolons so appending
        // LIMIT won't produce invalid SQL like "SELECT ...; LIMIT 1000".
        let finalQuery = input.query.replace(/[\s;]+$/g, "");

        let offset = 0;
        if (input.cursor) {
          try {
            const cursorData: unknown = JSON.parse(
              Buffer.from(input.cursor, "base64").toString("utf8"),
            );
            if (typeof cursorData === "object" && cursorData !== null && "offset" in cursorData && typeof cursorData.offset === "number") {
                offset = cursorData.offset;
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

        // Inject a safety limit if none is provided to prevent OOM or event loop blocking
        // on massive tables, especially critical for the WASM backend.
        // Only apply to SELECT/WITH — PRAGMA and EXPLAIN don't support LIMIT.
        const upperForLimit = finalQuery.toUpperCase();
        const isLimitable =
          upperForLimit.startsWith("SELECT") ||
          upperForLimit.startsWith("WITH");

        const limit = 50;
        // Strip string literals, identifiers, and comments to avoid false positives
        let strippedQuery = finalQuery.replace(/\/\*[\s\S]*?\*\//g, "");
        strippedQuery = strippedQuery.replace(/--.*$/gm, "");
        strippedQuery = strippedQuery.replace(/'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]/g, "");
        
        // Find the last occurrences of LIMIT and closing parenthesis.
        // A LIMIT is only considered "outer" (applying to the main query) if it 
        // appears after all subqueries/CTEs (i.e. after the last closing parenthesis).
        const lastLimitIndex = strippedQuery.toUpperCase().lastIndexOf("LIMIT");
        const lastParenIndex = strippedQuery.lastIndexOf(")");
        // SQLite LIMIT/OFFSET expressions cannot contain subqueries, so no parens should follow.
        const hasLimit = lastLimitIndex !== -1 && lastLimitIndex > lastParenIndex;

        if (isLimitable && !hasLimit) {
          finalQuery = `${finalQuery} LIMIT ${limit}`;
          if (offset > 0) {
            finalQuery = `${finalQuery} OFFSET ${offset}`;
          }
        } else if (isLimitable && hasLimit && offset > 0) {
          // Query already has LIMIT, just append OFFSET if it doesn't have one
          if (!/\bOFFSET\b/i.test(strippedQuery)) {
            finalQuery = `${finalQuery} OFFSET ${offset}`;
          }
        }

        const result = await adapter.executeReadQuery(finalQuery, input.params);

        let nextCursor: string | undefined;
        // If we didn't have a LIMIT originally, and we got 50 rows, there might be more
        if (isLimitable && !hasLimit && result.rows?.length === limit) {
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
