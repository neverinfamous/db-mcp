import { WriteQuerySchema, WriteQueryOutputSchema } from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError, ConflictError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { sanitizePromptInjection } from "../../../../utils/index.js";
/**
 * Execute a write SQL query (INSERT, UPDATE, DELETE)
 */
export function createWriteQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_write_query",
    description:
      "Execute an INSERT, UPDATE, or DELETE query. Returns affected row count. Use parameter binding for safety.",
    group: "core",
    inputSchema: WriteQuerySchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Write Query"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: {
        query: string;
        params?: unknown[] | undefined;
        expectedVersion?: number | undefined;
      };
      try {
        input = WriteQuerySchema.parse(
          resolveAliases(params, { sql: "query" }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowsAffected: 0,
        };
      }

      // Validate statement type: only allow DML statements.
      // Support CTE-prefixed writes (WITH ... INSERT/UPDATE/DELETE/REPLACE).
      const trimmedUpper = input.query.trim().toUpperCase();
      const allowedPrefixes = ["INSERT", "UPDATE", "DELETE", "REPLACE"];
      const rejectedPrefixes = [
        "SELECT",
        "PRAGMA",
        "EXPLAIN",
        "CREATE",
        "ALTER",
        "DROP",
        "TRUNCATE",
        "ATTACH",
        "DETACH",
        "VACUUM",
        "REINDEX",
        "ANALYZE",
      ];

      // For CTE-prefixed queries (WITH ...), look past the CTE preamble
      // to find the main DML keyword. We strip balanced parenthesized groups
      // so inner SELECT/etc. in CTE bodies don't cause false matches.
      let leadingKeyword = /^([A-Z]+)/.exec(trimmedUpper)?.[1] ?? "";
      if (leadingKeyword === "WITH") {
        // Fast O(N) parenthetical stripping to find the main DML keyword
        let stripped = "";
        let depth = 0;
        for (let i = 4; i < trimmedUpper.length; i++) {
          if (trimmedUpper[i] === "(") depth++;
          else if (trimmedUpper[i] === ")") depth--;
          else if (depth === 0) stripped += trimmedUpper[i];
        }
        const mainMatch =
          /\b(INSERT|UPDATE|DELETE|REPLACE|SELECT|PRAGMA|EXPLAIN|CREATE|ALTER|DROP|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b/.exec(
            stripped,
          );
        if (mainMatch) {
          leadingKeyword = mainMatch[1] ?? "";
        }
      }

      const isAllowed = allowedPrefixes.includes(leadingKeyword);
      if (!isAllowed) {
        const rejectedPrefix = rejectedPrefixes.find(
          (p) => p === leadingKeyword,
        );
        if (rejectedPrefix) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Statement type not allowed: ${rejectedPrefix} is not a DML statement. Use sqlite_read_query for SELECT, or appropriate admin tools for DDL.`,
                "VALIDATION_ERROR",
                {
                  suggestion: "Use the appropriate tool for this operation.",
                  details: {},
                },
              ),
            ),
            rowsAffected: 0,
          };
        }
        return {
          ...formatHandlerError(
            new ValidationError(
              `Unrecognized statement type. sqlite_write_query only accepts INSERT, UPDATE, DELETE, or REPLACE statements.`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Check your query syntax. For SELECT, use sqlite_read_query.",
                details: {},
              },
            ),
          ),
          rowsAffected: 0,
        };
      }

      if (input.expectedVersion === undefined) {
        // Strict Enforcement: Check if any modified table is versioned
        const tables: string[] = [];
        const tableRegex =
          /\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM|REPLACE\s+INTO)\s+(?:["'`]?([a-zA-Z0-9_]+)["'`]?)\b/gi;
        let match;
        while ((match = tableRegex.exec(input.query)) !== null) {
          if (match[1]) tables.push(match[1]);
        }

        if (tables.length > 0) {
          try {
            const placeholders = tables.map(() => "?").join(",");
            const sql = `SELECT m.name as tableName
                         FROM sqlite_master m
                         JOIN pragma_table_info(m.name) p
                         WHERE m.name IN (${placeholders}) AND p.name = '_version' LIMIT 1`;
            const versionCheck = await adapter.executeReadQuery(sql, tables);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return {
                ...formatHandlerError(
                  new ConflictError(
                    `expectedVersion is required when updating versioned table '${tableName}'`,
                    "CONFLICT_ERROR",
                    {
                      conflictType: "missing_expected_version",
                      suggestion:
                        "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                    },
                  ),
                ),
                rowsAffected: 0,
              };
            }
          } catch {
            // Ignore table lookup errors here, they will fail naturally during execution
          }
        }
      }

      try {
        const result = await adapter.executeWriteQuery(
          input.query,
          input.params,
        );
        if (result.rows) {
          result.rows = sanitizePromptInjection(result.rows) as Record<string, unknown>[];
        }

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return {
            ...formatHandlerError(
              new ConflictError(
                `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
                "CONFLICT_ERROR",
                {
                  conflictType: "version_mismatch_or_not_found",
                  suggestion: "Verify the row exists and the version matches.",
                },
              ),
            ),
            rowsAffected: 0,
          };
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          rows: result.rows,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowsAffected: 0,
        };
      }
    },
  };
}
