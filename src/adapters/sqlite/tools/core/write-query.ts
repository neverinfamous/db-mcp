import {
  WriteQuerySchema,
  WriteQueryValidationSchema,
  WriteQueryCodeModeValidationSchema,
  WriteQueryOutputSchema,
  type WriteQueryInput,
} from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError, ConflictError } from "../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import { extractMainStatementAfterWith, validateQuery } from "../../../query-validation.js";
import { parseLeadingStatement } from "./sql-ast.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: WriteQueryInput;
      try {
        input = isCodeMode
          ? WriteQueryCodeModeValidationSchema.parse(params)
          : WriteQueryValidationSchema.parse(params);
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowsAffected: 0,
        };
      }

      if (input.query.trim().length === 0) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement.",
            ),
          ),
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
        "VALUES",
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
      
      const cleanQuery = stripSqlComments(input.query)
        .replace(/^[;\s]+/, "")
        .trim();

      if (cleanQuery.length === 0) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement.",
            ),
          ),
          rowsAffected: 0,
        };
      }

      // Attempt to parse the AST to deterministically identify the primary statement type.
      // This correctly handles complex CTEs, string literals, and nested parentheses
      // without false positives.
      try {
        const stmt =
          cleanQuery.length > 0 ? parseLeadingStatement(cleanQuery) : undefined;
        if (stmt?.variant !== undefined) {
          leadingKeyword = stmt.variant.split(" ")[0]?.toUpperCase() ?? "";
          if (leadingKeyword === "INSERT" && stmt.action === "replace") {
            leadingKeyword = "REPLACE";
          }
        }
      } catch {
        // Fallback to deterministic CTE-aware extraction if parser fails (e.g., MATERIALIZED or modern SQLite syntax)
        const cleanUpper = cleanQuery.toUpperCase();
        leadingKeyword = /^([A-Z]+)/.exec(cleanUpper)?.[1] ?? "";
        if (leadingKeyword === "WITH") {
          const mainStmt = extractMainStatementAfterWith(cleanQuery);
          leadingKeyword = mainStmt
            ? (/^([A-Z]+)/.exec(mainStmt.toUpperCase())?.[1] ?? "")
            : "";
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

      // Pre-validate query safety (stacked statements, unsafe functions, blocked PRAGMAs)
      // before running OCC metadata lookups or WHERE _version checks.
      try {
        validateQuery(input.query, false);
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          rowsAffected: 0,
        };
      }

      const safeQuery = cleanQuery;

      // Strip string literals and identifiers in queryForStructure to match only top-level SQL keywords,
      // and strip only single-quoted string literals in queryWithoutStringLiterals so quoted identifiers
      // like "_version" or [_version] remain visible in the WHERE clause.
      let queryForStructure = "";
      let queryWithoutStringLiterals = "";
      let inString = false;
      let stringChar = "";
      for (let i = 0; i < safeQuery.length; i++) {
        const c = safeQuery[i] ?? " ";
        if (inString) {
          if (c === stringChar) {
            if ((stringChar === "'" || stringChar === '"' || stringChar === "`") && safeQuery[i + 1] === stringChar) {
              i++; // escaped quote
              queryForStructure += "  ";
              queryWithoutStringLiterals += stringChar === "'" ? "  " : `${c}${c}`;
            } else {
              inString = false;
              queryForStructure += " ";
              queryWithoutStringLiterals += stringChar === "'" ? " " : c;
            }
          } else {
            queryForStructure += " ";
            queryWithoutStringLiterals += stringChar === "'" ? " " : c;
          }
        } else {
          if (c === "'" || c === '"' || c === "`") {
            inString = true;
            stringChar = c;
            queryForStructure += " ";
            queryWithoutStringLiterals += c === "'" ? " " : c;
          } else if (c === "[") {
            inString = true;
            stringChar = "]";
            queryForStructure += " ";
            queryWithoutStringLiterals += c;
          } else {
            queryForStructure += c;
            queryWithoutStringLiterals += c;
          }
        }
      }

      if (input.expectedVersion === undefined) {
        // Strict Enforcement: Check if any modified table is versioned
        const targetTables: { schema: string | undefined; table: string }[] = [];
        // Match table name, allowing for optional schema prefix and quoting.
        // Group 1 matches the optional schema name; Group 2 matches the table name.
        // We use queryWithoutStringLiterals so single-quoted string literals do not trigger false positives,
        // while quoted identifiers ("...", `...`, [...]) remain intact.
        const identPattern = `(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"]|"")+"|\`(?:[^\`]|\`\`)+\\\`|\\[[^\\]]+\\])`;
        const tableRegex = new RegExp(
          `(?<!\\bDO\\s+)\\b(?:UPDATE(?:\\s+OR\\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE))?|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+(?:(${identPattern})\\s*\\.\\s*)?(${identPattern})`,
          "gi",
        );
        let match;
        while ((match = tableRegex.exec(queryWithoutStringLiterals)) !== null) {
          if (match[2]) {
            targetTables.push({
              schema: match[1] ? unquoteIdentifier(match[1]) : undefined,
              table: unquoteIdentifier(match[2]),
            });
          }
        }

        if (/\bON\s+CONFLICT\b/i.test(queryForStructure) && /\bDO\s+UPDATE\b/i.test(queryForStructure)) {
          const insertRegex = new RegExp(
            `\\bINSERT\\s+(?:OR\\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\\s+)?INTO\\s+(?:(${identPattern})\\s*\\.\\s*)?(${identPattern})`,
            "i",
          );
          const insertMatch = insertRegex.exec(queryWithoutStringLiterals);
          if (insertMatch?.[2]) {
            targetTables.push({
              schema: insertMatch[1] ? unquoteIdentifier(insertMatch[1]) : undefined,
              table: unquoteIdentifier(insertMatch[2]),
            });
          }
        }

        if (targetTables.length > 0) {
          try {
            for (const ref of targetTables) {
              const lowerTable = ref.table.toLowerCase();
              const sql =
                ref.schema !== undefined
                  ? `SELECT m.name as tableName
                     FROM pragma_table_list m
                     JOIN pragma_table_info(m.name, m.schema) p
                     WHERE m.type = 'table' AND lower(m.schema) = ? AND lower(m.name) = ? AND lower(p.name) = '_version'
                     LIMIT 1`
                  : `SELECT resolved.name as tableName
                     FROM (
                       SELECT m.schema, m.name
                       FROM pragma_table_list m
                       WHERE m.type = 'table' AND lower(m.name) = ?
                       ORDER BY CASE WHEN lower(m.schema) = 'temp' THEN 0 WHEN lower(m.schema) = 'main' THEN 1 ELSE 2 END
                       LIMIT 1
                     ) resolved
                     JOIN pragma_table_info(resolved.name, resolved.schema) p
                     WHERE lower(p.name) = '_version'
                     LIMIT 1`;
              const bindArgs =
                ref.schema !== undefined
                  ? [ref.schema.toLowerCase(), lowerTable]
                  : [lowerTable];
              const versionCheck = await adapter.executeReadQuery(sql, bindArgs);
              if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
                const tableName = rowString(versionCheck.rows[0], "tableName");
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
            }
          } catch {
            // Ignore table lookup errors here, they will fail naturally during execution
          }
        }
      } else {
        const queryUpper = queryForStructure.toUpperCase();

        // Find top-level WHERE, DO UPDATE, and RETURNING by tracking parenthesis depth
        let depth = 0;
        let whereIndex = -1;
        let doUpdateIndex = -1;
        let returningIndex = -1;
        for (let i = 0; i < queryUpper.length; i++) {
          if (queryUpper[i] === "(") depth++;
          else if (queryUpper[i] === ")") depth--;
          else if (depth === 0) {
            if (queryUpper.startsWith("WHERE", i)) {
              // Ensure word boundary
              if (
                (i === 0 || /\s/.test(queryUpper[i - 1] ?? "")) &&
                (i + 5 === queryUpper.length ||
                  /[\s(]/.test(queryUpper[i + 5] ?? ""))
              ) {
                whereIndex = i;
              }
            } else if (queryUpper.startsWith("DO", i)) {
              if (
                (i === 0 || /\s/.test(queryUpper[i - 1] ?? "")) &&
                /^DO\s+UPDATE\b/.test(queryUpper.slice(i))
              ) {
                doUpdateIndex = i;
              }
            } else if (queryUpper.startsWith("RETURNING", i)) {
              if (
                (i === 0 || /\s/.test(queryUpper[i - 1] ?? "")) &&
                (i + 9 === queryUpper.length ||
                  /[\s(]/.test(queryUpper[i + 9] ?? ""))
              ) {
                returningIndex = i;
              }
            }
          }
        }

        const isReplaceOrPlainInsert =
          leadingKeyword === "REPLACE" ||
          /\bINSERT\s+OR\s+REPLACE\b/i.test(queryForStructure) ||
          (leadingKeyword === "INSERT" && doUpdateIndex === -1);

        let validWhere = false;
        if (
          !isReplaceOrPlainInsert &&
          whereIndex !== -1 &&
          (doUpdateIndex === -1 || whereIndex > doUpdateIndex)
        ) {
          const endIdx = returningIndex > whereIndex ? returningIndex : queryWithoutStringLiterals.length;
          const whereIdentifiersSlice = queryWithoutStringLiterals.slice(whereIndex, endIdx);
          const whereStructureSlice = queryForStructure.slice(whereIndex, endIdx);

          // Strip any parenthesized subqueries (SELECT / WITH / VALUES) inside the WHERE clause
          // so that _version inside a subquery does not falsely satisfy top-level OCC validation.
          let topLevelWhere = "";
          let idx = 0;
          while (idx < whereStructureSlice.length) {
            if (whereStructureSlice[idx] === "(" && /^\s*(?:SELECT|WITH|VALUES)\b/i.test(whereStructureSlice.slice(idx + 1))) {
              let subDepth = 0;
              while (idx < whereStructureSlice.length) {
                if (whereStructureSlice[idx] === "(") subDepth++;
                else if (whereStructureSlice[idx] === ")") {
                  subDepth--;
                  if (subDepth === 0) {
                    idx++;
                    break;
                  }
                }
                idx++;
              }
              topLevelWhere += " ";
              continue;
            }
            topLevelWhere += whereIdentifiersSlice[idx] ?? " ";
            idx++;
          }

          if (/\b_VERSION\b/i.test(topLevelWhere)) {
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
          safeQuery,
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
