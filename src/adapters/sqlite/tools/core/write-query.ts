import { WriteQuerySchema, WriteQueryOutputSchema } from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError, ConflictError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import sqliteParser from "sqlite-parser";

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
        params?: unknown[] | Record<string, unknown> | undefined;
        expectedVersion?: number | undefined;
      };
      try {
        input = WriteQuerySchema.parse(
          resolveAliases(params, { sql: "query", parameters: "params" }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowsAffected: 0,
        };
      }

      // Validate statement type: only allow DML statements.
      // Support CTE-prefixed writes (WITH ... INSERT/UPDATE/DELETE/REPLACE).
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

      let leadingKeyword = "";
      
      // Attempt to parse the AST to deterministically identify the primary statement type.
      // This correctly handles complex CTEs, string literals, and nested parentheses
      // without false positives.
      try {
        const ast = sqliteParser(input.query) as { statement?: { variant?: string; action?: string }[] } | null;
        if (ast !== null && Array.isArray(ast.statement) && ast.statement.length > 0) {
          const stmt = ast.statement[0];
          if (stmt?.variant !== undefined) {
            leadingKeyword = stmt.variant.split(" ")[0]?.toUpperCase() ?? "";
            if (leadingKeyword === "INSERT" && stmt.action === "replace") {
              leadingKeyword = "REPLACE";
            }
          }
        }
      } catch {
        // Fallback to string-walking heuristic if parser fails (e.g., partial queries or unsupported syntax)
        const cleanQuery = stripSqlComments(input.query).trim();
        const cleanUpper = cleanQuery.toUpperCase();
        leadingKeyword = /^([A-Z]+)/.exec(cleanUpper)?.[1] ?? "";
        if (leadingKeyword === "WITH") {
          let stripped = "";
          let depth = 0;
          let inString = false;
          let stringChar = "";
          for (let i = 4; i < cleanQuery.length; i++) {
            const c = cleanQuery[i];
            if (inString) {
              if (c === stringChar) {
                if (cleanQuery[i + 1] === stringChar) {
                  i++; // escape
                } else {
                  inString = false;
                }
              }
              continue;
            }
            if (c === "'" || c === '"' || c === "`") {
              inString = true;
              stringChar = c;
              continue;
            }
            if (c === "(") depth++;
            else if (c === ")") depth--;
            else if (depth === 0) stripped += c;
          }
          const mainMatch =
            /\b(INSERT|UPDATE|DELETE|REPLACE|SELECT|PRAGMA|EXPLAIN|CREATE|ALTER|DROP|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b/i.exec(
              stripped,
            );
          if (mainMatch) {
            leadingKeyword = mainMatch[1]?.toUpperCase() ?? "";
          }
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

      const safeQuery = stripSqlComments(input.query).trim();

      // Strip string literals and identifiers to ensure we only match actual SQL keywords
      // We blank out the contents with spaces to preserve string length and indices.
      let queryForStructure = "";
      let inString = false;
      let stringChar = "";
      for (let i = 0; i < safeQuery.length; i++) {
        const c = safeQuery[i];
        if (inString) {
          if (c === stringChar) {
            if ((stringChar === "'" || stringChar === '"') && safeQuery[i + 1] === stringChar) {
              i++; // escaped quote
              queryForStructure += "  ";
            } else {
              inString = false;
              queryForStructure += " ";
            }
          } else {
            queryForStructure += " ";
          }
        } else {
          if (c === "'" || c === '"' || c === "`") {
            inString = true;
            stringChar = c;
            queryForStructure += " ";
          } else if (c === "[") {
            inString = true;
            stringChar = "]";
            queryForStructure += " ";
          } else {
            queryForStructure += c;
          }
        }
      }

      if (input.expectedVersion === undefined) {
        // Strict Enforcement: Check if any modified table is versioned
        const tables: string[] = [];
        // Match table name, allowing for optional schema prefix and quoting.
        // Group 1 matches the table name with or without quotes.
        // We use safeQuery here because queryForStructure has stripped the table names if they were quoted!
        const tableRegex =
          /\b(?:UPDATE(?:\s+OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE))?|DELETE\s+FROM|REPLACE\s+INTO)\s+(?:(?:[a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])\.)?([a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])/gi;
        let match;
        while ((match = tableRegex.exec(safeQuery)) !== null) {
          if (match[1]) {
            // Strip quotes if present
            tables.push(match[1].replace(/^["'`[]|["'`\]]$/g, ""));
          }
        }

        if (/\bON\s+CONFLICT\b/i.test(queryForStructure) && /\bDO\s+UPDATE\b/i.test(queryForStructure)) {
          const insertMatch = /\bINSERT\s+(?:OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\s+)?INTO\s+(?:(?:[a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])\.)?([a-zA-Z_][a-zA-Z0-9_]*|["'`[][^"'`\]]+["'`\]])/i.exec(safeQuery);
          if (insertMatch?.[1]) {
            tables.push(insertMatch[1].replace(/^["'`[]|["'`\]]$/g, ""));
          }
        }

        if (tables.length > 0) {
          try {
            const placeholders = tables.map(() => "?").join(",");
            const sql = `SELECT m.name as tableName
                         FROM sqlite_master m
                         JOIN pragma_table_info(m.name) p
                         WHERE m.name IN (${placeholders}) AND lower(p.name) = '_version' LIMIT 1`;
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
      } else {
        const queryUpper = queryForStructure.toUpperCase();
        
        // Find top-level WHERE by tracking parenthesis depth
        let depth = 0;
        let whereIndex = -1;
        let returningIndex = -1;
        for (let i = 0; i < queryUpper.length; i++) {
          if (queryUpper[i] === '(') depth++;
          else if (queryUpper[i] === ')') depth--;
          else if (depth === 0) {
            if (queryUpper.startsWith("WHERE", i)) {
              // Ensure word boundary
              if ((i === 0 || /\s/.test(queryUpper[i - 1] ?? "")) &&
                  (i + 5 === queryUpper.length || /[\s(]/.test(queryUpper[i + 5] ?? ""))) {
                whereIndex = i;
              }
            } else if (queryUpper.startsWith("RETURNING", i)) {
              if ((i === 0 || /\s/.test(queryUpper[i - 1] ?? "")) &&
                  (i + 9 === queryUpper.length || /[\s(]/.test(queryUpper[i + 9] ?? ""))) {
                returningIndex = i;
              }
            }
          }
        }
        
        let validWhere = false;
        if (whereIndex !== -1) {
          const whereClauseStr = returningIndex > whereIndex 
            ? queryForStructure.slice(whereIndex, returningIndex) 
            : queryForStructure.slice(whereIndex);
            
          if (/\b_VERSION\b/i.test(whereClauseStr)) {
            validWhere = true;
          }
        }

        if (!validWhere) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "When providing expectedVersion, you must include '_version = ?' (or expectedVersion) in your query's WHERE clause to enforce optimistic concurrency.",
                "VALIDATION_ERROR",
                {
                  suggestion: "Add 'AND _version = ?' to your query's WHERE clause and pass the expected version in your params.",
                  details: {}
                }
              )
            ),
            rowsAffected: 0,
          };
        }
      }

      try {
        const result = await adapter.executeWriteQuery(
          input.query,
          input.params,
        );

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
