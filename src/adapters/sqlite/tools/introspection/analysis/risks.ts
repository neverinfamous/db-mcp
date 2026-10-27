/**
 * Migration Risks Tool
 *
 * Analyze DDL statements for SQLite-specific migration risks.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationRisksOutputSchema,
  MigrationRisksSchema,
} from "../../../schemas/introspection.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { mapStrictAliases } from "../graph/helpers.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../../../../query-validation.js";

// =============================================================================
// Schemas
// =============================================================================

// =============================================================================
// Helper: Quote-aware SQL statement splitter
// =============================================================================

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let stmtStart = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
      }
    } else if (inBlockComment) {
      if (ch === "*" && nextCh === "/") {
        i++;
        inBlockComment = false;
      }
    } else if (inSingleQuote) {
      if (ch === "'") {
        if (nextCh === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
    } else if (inDoubleQuote) {
      if (ch === '"') {
        if (nextCh === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
    } else if (inBacktick) {
      if (ch === "`") {
        if (nextCh === "`") {
          i++;
        } else {
          inBacktick = false;
        }
      }
    } else if (inBracket) {
      if (ch === "]") {
        inBracket = false;
      }
    } else {
      if (ch === "-" && nextCh === "-") {
        inLineComment = true;
        i++;
      } else if (ch === "/" && nextCh === "*") {
        inBlockComment = true;
        i++;
      } else if (ch === "'") {
        inSingleQuote = true;
      } else if (ch === '"') {
        inDoubleQuote = true;
      } else if (ch === "`") {
        inBacktick = true;
      } else if (ch === "[") {
        inBracket = true;
      } else if (ch === ";") {
        const currentAnalyzed = stripCommentsAndLiterals(
          sql.substring(stmtStart, i),
        ).trim();
        const isTriggerBody =
          /^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(
            currentAnalyzed,
          ) && /\bBEGIN\b/i.test(currentAnalyzed);

        if (isTriggerBody) {
          if (/(?:;|\bBEGIN)\s*END$/i.test(currentAnalyzed)) {
            const trimmed = sql.substring(stmtStart, i + 1).trim();
            if (trimmed.length > 0) {
              statements.push(trimmed);
            }
            stmtStart = i + 1;
          }
        } else {
          const trimmed = sql.substring(stmtStart, i).trim();
          if (trimmed.length > 0) {
            statements.push(trimmed);
          }
          stmtStart = i + 1;
        }
      }
    }
  }

  if (stmtStart < sql.length) {
    const trimmed = sql.substring(stmtStart).trim();
    if (trimmed.length > 0) {
      statements.push(trimmed);
    }
  }

  return statements;
}

// =============================================================================
// Helper: Strip comments and literals for safe regex analysis
// =============================================================================

function stripCommentsAndLiterals(sql: string): string {
  let result = "";
  let i = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inBacktick = false;
  let inBracket = false;
  let inLineComment = false;
  let inBlockComment = false;

  while (i < sql.length) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        result += ch;
      }
      i++;
    } else if (inBlockComment) {
      if (ch === "*" && nextCh === "/") {
        inBlockComment = false;
        result += " ";
        i += 2;
      } else {
        i++;
      }
    } else if (inSingleQuote) {
      if (ch === "'") {
        if (nextCh === "'") {
          i += 2; // skip escaped quote
        } else {
          inSingleQuote = false;
          result += "'";
          i++;
        }
      } else {
        i++;
      }
    } else if (inDoubleQuote) {
      if (ch === '"') {
        if (nextCh === '"') {
          i += 2; // skip escaped quote
        } else {
          inDoubleQuote = false;
          result += '_" ';
          i++;
        }
      } else {
        i++;
      }
    } else if (inBacktick) {
      if (ch === "`") {
        if (nextCh === "`") {
          i += 2; // skip escaped backtick
        } else {
          inBacktick = false;
          result += "_` ";
          i++;
        }
      } else {
        i++;
      }
    } else if (inBracket) {
      if (ch === "]") {
        inBracket = false;
        result += "_] ";
      }
      i++;
    } else {
      if (ch === "-" && nextCh === "-") {
        inLineComment = true;
        i += 2;
      } else if (ch === "/" && nextCh === "*") {
        inBlockComment = true;
        i += 2;
      } else if (ch === "'") {
        inSingleQuote = true;
        result += "'";
        i++;
      } else if (ch === '"') {
        // Preserve quote delimiters with a single neutral placeholder and surrounding
        // spaces so regexes matching quoted identifiers work even without whitespace.
        inDoubleQuote = true;
        result += ' "';
        i++;
      } else if (ch === "`") {
        inBacktick = true;
        result += " `";
        i++;
      } else if (ch === "[") {
        inBracket = true;
        result += " [";
        i++;
      } else {
        result += ch;
        i++;
      }
    }
  }
  return result;
}

const SQL_IDENT_CAPTURE =
  `(?:"((?:[^"]|"")+)"|'((?:[^']|'')*)'|\`((?:[^\`]|\`\`)+)\`|\\[([^\\]]+)\\]|([A-Za-z0-9_$\\u0080-\\uFFFF]+))`;
const SQL_TABLE_REF_PART = `(?:${SQL_IDENT_CAPTURE}\\s*\\.\\s*)?${SQL_IDENT_CAPTURE}`;

function unescapeMatchedIdent(
  groups: (string | undefined)[],
): string | undefined {
  const [dq, sq, bt, br, bare] = groups;
  if (dq !== undefined) return dq.replace(/""/g, '"');
  if (sq !== undefined) return sq.replace(/''/g, "'");
  if (bt !== undefined) return bt.replace(/``/g, "`");
  if (br !== undefined) return br;
  return bare;
}

function extractTableRefFromGroups(
  groups: (string | undefined)[],
): { schema: string | undefined; table: string | undefined } {
  const schema = unescapeMatchedIdent(groups.slice(0, 5));
  const table = unescapeMatchedIdent(groups.slice(5, 10));
  return { schema, table };
}

/**
 * Check whether an already-sanitized statement contains a top-level WHERE keyword
 * (outside parenthesized subqueries).
 */
function hasTopLevelWhere(analyzedSql: string): boolean {
  let depth = 0;
  for (let i = 0; i < analyzedSql.length; i++) {
    const ch = analyzedSql[i] ?? "";
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      const prev = i === 0 ? " " : (analyzedSql[i - 1] ?? " ");
      if (
        /[^a-zA-Z0-9_]/.test(prev) &&
        /^WHERE\b/i.test(analyzedSql.slice(i))
      ) {
        return true;
      }
    }
  }
  return false;
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createMigrationRisksTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_risks",
    description:
      "Analyze DDL statements for SQLite-specific migration risks. Detects ALTER TABLE limitations, large table operations, column type changes, destructive operations, and FTS5 rebuild requirements.",
    group: "introspection",
    inputSchema: MigrationRisksSchema,
    outputSchema: MigrationRisksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Migration Risks"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = MigrationRisksSchema.parse(
          mapStrictAliases(params, {
            query: "sql",
            queries: "statements",
            ddl: "statements",
          }),
        );

        interface Risk {
          statement: string;
          statementIndex: number;
          riskLevel: "low" | "medium" | "high" | "critical";
          category: string;
          description: string;
          mitigation?: string | undefined;
        }

        const risks: Risk[] = [];
        const riskOrder = { low: 0, medium: 1, high: 2, critical: 3 };
        let highestRisk: "low" | "medium" | "high" | "critical" = "low";

        // Get existing table info for context
        // Ensure schema manager is initialized or fallback
        const sm: unknown = "schemaManager" in adapter ? (Reflect.get(adapter, "schemaManager") as unknown) : undefined;
        let tableNames: string[];

        const isSmObj = typeof sm === "object" && sm !== null;
        const getRawFn = isSmObj ? (Reflect.get(sm, "getRawTableNames") as unknown) : undefined;

        if (isSmObj && typeof getRawFn === "function") {
          tableNames = await (getRawFn as () => Promise<string[]>).call(sm);
        } else {
          const tablesResult = await adapter.executeReadQuery(
            `SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_mcp_%' ORDER BY name`,
          );
          tableNames = (tablesResult.rows ?? []).map(
            (r) => rowString(r, "name"),
          );
        }

        const existingTables = new Set(tableNames.map((name) => name.toLowerCase()));
        const createdInBatch = new Set<string>();
        const tempCreatedInBatch = new Set<string>();

        // Pre-compute FK dependencies to avoid N+1 queries (explicitly targeting main schema
        // so TEMP tables with matching names cannot shadow foreign key lists)
        const dependentMap = new Map<string, Set<string>>();
        try {
          const fkResult = await adapter.executeReadQuery(
            `WITH user_tables AS (
               SELECT name FROM main.sqlite_master 
               WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_mcp_%'
             )
             SELECT t.name as dependent_table, f."table" as referenced_table
             FROM user_tables t
             JOIN pragma_foreign_key_list(t.name, 'main') f`
          );
          for (const row of fkResult.rows ?? []) {
             const dependentTable = rowString(row, "dependent_table");
             const referencedTable = rowString(row, "referenced_table").toLowerCase();
             if (dependentTable.toLowerCase() === referencedTable) continue;
             if (!dependentMap.has(referencedTable)) {
                dependentMap.set(referencedTable, new Set());
             }
             const set = dependentMap.get(referencedTable);
             if (set) {
               set.add(dependentTable);
             }
          }
        } catch {
          // Fallback for backends that do not support pragma_foreign_key_list table-valued function
          for (const t of tableNames) {
            try {
              const fkRes = await adapter.executeReadQuery(
                `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(t)})`,
              );
              for (const row of fkRes.rows ?? []) {
                const referencedTable = rowString(row, "table").toLowerCase();
                if (t.toLowerCase() === referencedTable) continue;
                if (!dependentMap.has(referencedTable)) {
                  dependentMap.set(referencedTable, new Set());
                }
                const set = dependentMap.get(referencedTable);
                if (set) {
                  set.add(t);
                }
              }
            } catch {
              // ignore individual table errors
            }
          }
        }

        let totalParsedStatements = 0;

        for (let i = 0; i < input.statements.length; i++) {
          const rawStmt = input.statements[i];
          if (rawStmt === undefined || rawStmt.length === 0) continue;

          // Remove SQL comments (single-line and multi-line) from the beginning
          // so that validKeywords check doesn't fail on commented statements.
          const cleanedStmt = rawStmt
            .replace(/^(--[^\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/|\s)+/g, "")
            .trim();
          if (cleanedStmt.length === 0) continue; // Skip if it was only comments/whitespace

          // Split statements using quote-aware splitter to handle multiple statements in a single string
          const parts = splitSqlStatements(cleanedStmt);
          totalParsedStatements += parts.length;

          for (const stmtPart of parts) {
            // Strip any leading comments from each statement part
            const cleanedPart = stmtPart
              .replace(/^(--[^\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/|\s)+/g, "")
              .trim();
            if (cleanedPart.length === 0) {
              totalParsedStatements--; // Decrement if we skip this part
              continue;
            }

            const noCommentsPart = stripSqlComments(cleanedPart).trim();
            const analyzedPart = stripCommentsAndLiterals(cleanedPart).trim();
            const effectiveAnalyzedPart = /^WITH\b/i.test(analyzedPart)
              ? (extractMainStatementAfterWith(analyzedPart) ?? analyzedPart)
              : analyzedPart;
            const effectiveNoCommentsPart = /^WITH\b/i.test(noCommentsPart)
              ? (extractMainStatementAfterWith(noCommentsPart) ?? noCommentsPart)
              : noCommentsPart;

            const addRisk = (
              riskLevel: Risk["riskLevel"],
              category: string,
              description: string,
              mitigation?: string,
            ): void => {
              risks.push({
                statement:
                  cleanedPart.substring(0, 100) +
                  (cleanedPart.length > 100 ? "..." : ""),
                statementIndex: i, // keep original array index
                riskLevel,
                category,
                description,
                ...(mitigation !== undefined ? { mitigation } : {}),
              });
              if (riskOrder[riskLevel] > riskOrder[highestRisk]) {
                highestRisk = riskLevel;
              }
            };

            // Track table creations in this batch to prevent false alarms on DROP
            if (/^CREATE\s+(?:(?:TEMP|TEMPORARY|VIRTUAL)\s+)?TABLE\b/i.test(analyzedPart)) {
              const createTableRegex = new RegExp(
                `CREATE\\s+(?:(TEMP|TEMPORARY)\\s+|VIRTUAL\\s+)?TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
                "i",
              );
              const match = createTableRegex.exec(noCommentsPart);
              const isTempKeyword = match?.[1] !== undefined;
              const { schema: createSchema, table: tableName } = match
                ? extractTableRefFromGroups(match.slice(2, 12))
                : { schema: undefined, table: undefined };
              if (tableName) {
                const lowerName = tableName.toLowerCase();
                const hasIfNotExists = /\bIF\s+NOT\s+EXISTS\b/i.test(analyzedPart);
                const isTempTable =
                  isTempKeyword || createSchema?.toLowerCase() === "temp";

                if (isTempTable) {
                  if (!hasIfNotExists && tempCreatedInBatch.has(lowerName)) {
                    addRisk(
                      "high",
                      "syntax",
                      `Table '${tableName}' already exists. CREATE TABLE will fail unless IF NOT EXISTS is used.`,
                      "Add IF NOT EXISTS or verify the table name.",
                    );
                  }
                  tempCreatedInBatch.add(lowerName);
                } else {
                  if (
                    !hasIfNotExists &&
                    (existingTables.has(lowerName) || createdInBatch.has(lowerName))
                  ) {
                    addRisk(
                      "high",
                      "syntax",
                      `Table '${tableName}' already exists. CREATE TABLE will fail unless IF NOT EXISTS is used.`,
                      "Add IF NOT EXISTS or verify the table name.",
                    );
                  }

                  if (!existingTables.has(lowerName)) {
                    createdInBatch.add(lowerName);
                  }
                }
              }
            }

            const validKeywords = [
              "CREATE",
              "ALTER",
              "DROP",
              "VACUUM",
              "BEGIN",
              "COMMIT",
              "ROLLBACK",
              "END",
              "PRAGMA",
              "INSERT",
              "UPDATE",
              "DELETE",
              "REPLACE",
              "SELECT",
              "WITH",
              "VALUES",
              "ATTACH",
              "DETACH",
              "REINDEX",
              "ANALYZE",
              "SAVEPOINT",
              "RELEASE",
              "EXPLAIN",
            ];
            const validKeywordRegex = new RegExp(
              `^(?:${validKeywords.join("|")})\\b`,
              "i",
            );

            if (!validKeywordRegex.test(analyzedPart)) {
              addRisk(
                "high",
                "syntax",
                "Statement does not appear to begin with a recognized SQLite command.",
                "Verify SQL syntax. Commands should start with valid SQLite keywords like CREATE, ALTER, etc.",
              );
              continue; // Skip further analysis for this part
            }

            // Unsupported non-TABLE ALTER commands (e.g. ALTER VIEW, ALTER INDEX, ALTER TRIGGER)
            if (
              /^ALTER\b/i.test(analyzedPart) &&
              !/^ALTER\s+TABLE\b/i.test(analyzedPart)
            ) {
              addRisk(
                "critical",
                "alter_limitation",
                "SQLite only supports ALTER TABLE; other objects (such as views, indexes, or triggers) cannot be altered directly.",
                "Drop and recreate the object instead of using ALTER.",
              );
            }

            // ALTER TABLE limitations
            if (/^ALTER\s+TABLE\b/i.test(analyzedPart)) {
              if (
                /\b(?:MODIFY|CHANGE)\s+(?:COLUMN\s+)?(?:\w+|["'`[\]])/i.test(analyzedPart) ||
                /\bALTER\s+COLUMN\b/i.test(analyzedPart) ||
                /\bALTER\s+TABLE\s+(?:(?:\w+|"(?:[^"]|"")+"|'(?:[^']|'')*'|`(?:[^`]|``)+`|\[[^\]]+\])\s*\.\s*)?(?:"(?:[^"]|"")+"|'(?:[^']|'')*'|`(?:[^`]|``)+`|\[[^\]]+\]|\w+)\s+ALTER\s+(?:COLUMN\s+)?(?:\w+|["'`[\]])/i.test(analyzedPart)
              ) {
                addRisk(
                  "critical",
                  "alter_limitation",
                  "SQLite does not support ALTER COLUMN, MODIFY COLUMN, or CHANGE COLUMN.",
                  "Use the copy-table strategy: create new table, copy data, drop old, rename.",
                );
              }
              if (/\bDROP\s+(?:CONSTRAINT\b|PRIMARY\s+KEY\b|FOREIGN\s+KEY\b)/i.test(analyzedPart)) {
                addRisk(
                  "critical",
                  "alter_limitation",
                  "SQLite does not support dropping constraints (DROP CONSTRAINT, DROP PRIMARY KEY, DROP FOREIGN KEY) via ALTER TABLE.",
                  "Create a new table without the constraint, copy data, drop old, and rename.",
                );
              } else if (/\bDROP\s+(?:COLUMN\s+)?(?:\w+|["'`[\]])/i.test(analyzedPart)) {
                addRisk(
                  "high",
                  "alter_limitation",
                  "ALTER TABLE DROP COLUMN requires SQLite 3.35.0+. Older versions will fail.",
                  "Verify SQLite version >= 3.35.0, or use the copy-table strategy.",
                );
              }
              const isRenameColumn = /\bRENAME\s+COLUMN\b/i.test(analyzedPart) || /\bRENAME\s+(?!\bTO\b)(?:["'`[\]\w]+)\s+TO\b/i.test(analyzedPart);
              if (isRenameColumn) {
                addRisk(
                  "medium",
                  "alter_limitation",
                  "ALTER TABLE RENAME COLUMN requires SQLite 3.25.0+. Older versions will fail.",
                  "Verify SQLite version >= 3.25.0.",
                );
              }
              const isTableConstraintAdd = /\bADD\s+(?:CONSTRAINT\b|FOREIGN\s+KEY\b|CHECK\s*\()/i.test(analyzedPart);
              const isAddColumn = !isTableConstraintAdd && /\bADD\s+(?:COLUMN\s+)?/i.test(analyzedPart);
              if (isTableConstraintAdd) {
                addRisk(
                  "critical",
                  "alter_limitation",
                  "SQLite does not support ADD CONSTRAINT, ADD FOREIGN KEY, or ADD CHECK via ALTER TABLE.",
                  "Create a new table with the constraint, copy data, drop old, and rename.",
                );
              }
              if (isAddColumn && /\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\([\s\S]*\)\s*STORED\b/i.test(analyzedPart)) {
                addRisk(
                  "critical",
                  "alter_limitation",
                  "SQLite does not support adding a STORED generated column via ALTER TABLE (only VIRTUAL generated columns can be added).",
                  "Use a VIRTUAL generated column or recreate the table via the copy-table strategy.",
                );
              }
              if (isAddColumn && /\bDEFAULT\s+CURRENT_(?:TIME|DATE|TIMESTAMP)\b/i.test(analyzedPart)) {
                addRisk(
                  "high",
                  "alter_limitation",
                  "Adding a column with a non-constant DEFAULT (CURRENT_TIME, CURRENT_DATE, CURRENT_TIMESTAMP) will fail if the table has existing rows.",
                  "Use a constant DEFAULT or add the column as nullable and backfill.",
                );
              }
              if (isAddColumn && /\bNOT\s+NULL\b/i.test(analyzedPart)) {
                if (
                  (!/\bDEFAULT\b/i.test(analyzedPart) ||
                    /\bDEFAULT\s+NULL\b/i.test(analyzedPart)) &&
                  !/\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(/i.test(analyzedPart)
                ) {
                  addRisk(
                    "high",
                    "alter_limitation",
                    "Adding a NOT NULL column without DEFAULT will fail if the table has existing rows.",
                    "Add a DEFAULT value or make the column nullable.",
                  );
                }
              }
              if (isAddColumn && /\bPRIMARY\s+KEY\b/i.test(analyzedPart)) {
                addRisk(
                  "critical",
                  "alter_limitation",
                  "SQLite does not support adding a PRIMARY KEY column via ALTER TABLE.",
                  "Use the copy-table strategy: create new table, copy data, drop old, rename.",
                );
              }
              if (isAddColumn && /\bUNIQUE\b/i.test(analyzedPart)) {
                addRisk(
                  "high",
                  "alter_limitation",
                  "Adding a UNIQUE column that may conflict with existing data will fail.",
                  "Verify no duplicate values exist, or add the column as nullable first.",
                );
              }

              const renameTableRegex = new RegExp(
                `ALTER\\s+TABLE(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}(?:\\s+|(?<=["'\`\\]]))RENAME\\s+TO(?:\\s+|(?=["'\`\\[]))${SQL_IDENT_CAPTURE}`,
                "i",
              );
              const renameTableMatch = renameTableRegex.exec(noCommentsPart);
              if (renameTableMatch) {
                const { schema: renameSchema, table: oldTableName } =
                  extractTableRefFromGroups(renameTableMatch.slice(1, 11));
                const newTableName = unescapeMatchedIdent(
                  renameTableMatch.slice(11, 16),
                );
                if (oldTableName && newTableName) {
                  const oldLower = oldTableName.toLowerCase();
                  const newLower = newTableName.toLowerCase();
                  const isTempRename =
                    renameSchema?.toLowerCase() === "temp" ||
                    (renameSchema?.toLowerCase() !== "main" &&
                      tempCreatedInBatch.has(oldLower));

                  if (isTempRename) {
                    if (tempCreatedInBatch.has(newLower)) {
                      addRisk(
                        "high",
                        "syntax",
                        `Target table '${newTableName}' already exists. RENAME TO will fail.`,
                        "Ensure target table name is unique or drop it first.",
                      );
                    } else if (tempCreatedInBatch.has(oldLower)) {
                      tempCreatedInBatch.delete(oldLower);
                      tempCreatedInBatch.add(newLower);
                    }
                  } else if (existingTables.has(newLower) || createdInBatch.has(newLower)) {
                    addRisk(
                      "high",
                      "syntax",
                      `Target table '${newTableName}' already exists. RENAME TO will fail.`,
                      "Ensure target table name is unique or drop it first.",
                    );
                  } else {
                    if (existingTables.has(oldLower)) {
                      existingTables.add(newLower);
                      existingTables.delete(oldLower);
                    }
                    if (createdInBatch.has(oldLower)) {
                      createdInBatch.add(newLower);
                      createdInBatch.delete(oldLower);
                    }
                    if (dependentMap.has(oldLower)) {
                      const deps = dependentMap.get(oldLower);
                      if (deps) {
                        dependentMap.set(newLower, deps);
                      }
                      dependentMap.delete(oldLower);
                    }
                    for (const deps of dependentMap.values()) {
                      for (const dep of Array.from(deps)) {
                        if (dep.toLowerCase() === oldLower) {
                          deps.delete(dep);
                          deps.add(newTableName);
                        }
                      }
                    }
                  }
                }
              }
            }

            // DROP TABLE risks
            if (/^DROP\s+TABLE\b/i.test(analyzedPart)) {
              const dropTableRegex = new RegExp(
                `DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?(?:\\s+|(?=["'\`\\[]))${SQL_TABLE_REF_PART}`,
                "i",
              );
              const tableMatch = dropTableRegex.exec(noCommentsPart);
              const { schema: dropSchema, table: tableName } = tableMatch
                ? extractTableRefFromGroups(tableMatch.slice(1, 11))
                : { schema: undefined, table: undefined };
              const isTempDrop = dropSchema?.toLowerCase() === "temp";
              const isMainDrop = dropSchema?.toLowerCase() === "main";
              const lowerTableName = tableName?.toLowerCase();

              if (
                lowerTableName &&
                (isTempDrop
                  ? tempCreatedInBatch.has(lowerTableName)
                  : isMainDrop
                    ? createdInBatch.has(lowerTableName)
                    : createdInBatch.has(lowerTableName) ||
                      tempCreatedInBatch.has(lowerTableName))
              ) {
                // Table was created in this same migration batch, so dropping it is not a data loss risk
                addRisk(
                  "low",
                  "destructive",
                  `DROP TABLE '${tableName}' is dropping a table created in the same batch.`,
                );
                if (isTempDrop || (!isMainDrop && tempCreatedInBatch.has(lowerTableName))) {
                  tempCreatedInBatch.delete(lowerTableName);
                } else {
                  createdInBatch.delete(lowerTableName);
                }
              } else if (
                !isTempDrop &&
                tableName !== undefined &&
                lowerTableName !== undefined &&
                existingTables.has(lowerTableName)
              ) {
                // Check for FK dependents (tables that reference this one)
                let dependentInfo = "";
                const dependents = Array.from(
                  dependentMap.get(lowerTableName) ?? [],
                );
                if (dependents.length > 0) {
                  dependentInfo = ` Tables with FK references to '${tableName}': ${dependents.join(", ")}.`;
                }
                addRisk(
                  "critical",
                  "destructive",
                  `DROP TABLE will permanently delete '${tableName}' and all its data.${dependentInfo}`,
                  `Back up data first with sqlite_backup or export the table.${dependentInfo ? " Handle or drop dependent tables first." : ""}`,
                );
                existingTables.delete(lowerTableName);
                createdInBatch.delete(lowerTableName);
                dependentMap.delete(lowerTableName);
                for (const deps of dependentMap.values()) {
                  for (const dep of Array.from(deps)) {
                    if (dep.toLowerCase() === lowerTableName) {
                      deps.delete(dep);
                    }
                  }
                }
              } else if (tableName !== undefined && lowerTableName !== undefined) {
                const hasIfExists = /\bIF\s+EXISTS\b/i.test(analyzedPart);
                if (hasIfExists) {
                  addRisk(
                    "low",
                    "destructive",
                    `Table '${tableName}' does not currently exist. IF EXISTS prevents an error.`,
                  );
                } else {
                  addRisk(
                    "medium",
                    "syntax",
                    `Table '${tableName}' does not currently exist. This will cause an error unless IF EXISTS is used.`,
                    "Add IF EXISTS or verify the table name.",
                  );
                }
              } else {
                addRisk(
                  "high",
                  "destructive",
                  "DROP TABLE will permanently delete the table and all its data.",
                  "Back up data first.",
                );
              }
            }

          // DROP INDEX risks
          if (/^DROP\s+INDEX/i.test(analyzedPart)) {
            addRisk(
              "medium",
              "index_removal",
              "Dropping an index may degrade query performance for queries that relied on it.",
              "Verify no critical queries depend on this index before dropping. Use sqlite_query_plan to check.",
            );
          }

          // DELETE without WHERE (including CTE-prefixed DELETE and subquery-only WHERE)
          if (
            /^DELETE\b/i.test(effectiveAnalyzedPart) &&
            !hasTopLevelWhere(effectiveAnalyzedPart)
          ) {
            addRisk(
              "critical",
              "data_loss",
              "DELETE without WHERE clause will remove all rows from the table.",
              "Add a WHERE clause to target specific rows.",
            );
          }

          // UPDATE without WHERE (including CTE-prefixed UPDATE and subquery-only WHERE)
          if (
            /^UPDATE\b/i.test(effectiveAnalyzedPart) &&
            !hasTopLevelWhere(effectiveAnalyzedPart)
          ) {
            addRisk(
              "critical",
              "data_loss",
              "UPDATE without WHERE clause will modify all rows in the table.",
              "Add a WHERE clause to target specific rows.",
            );
          }

          // VACUUM considerations
          if (/^VACUUM\b/i.test(analyzedPart)) {
            addRisk(
              "medium",
              "performance",
              "VACUUM requires double the database size in free disk space and locks the database exclusively.",
              "Schedule during low-traffic periods. Ensure sufficient disk space.",
            );
          }

          // CREATE TABLE with FTS5
          if (
            /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(analyzedPart) &&
            /\bFTS5\b/i.test(analyzedPart)
          ) {
            addRisk(
              "low",
              "fts5",
              "FTS5 virtual tables require rebuild after bulk data changes for accurate search results.",
              "After populating data, run: INSERT INTO table(table) VALUES('rebuild')",
            );
          }

          // Transaction-wrapped DDL
          if (/^(?:BEGIN|COMMIT|ROLLBACK|END)\b/i.test(analyzedPart)) {
            addRisk(
              "low",
              "transaction",
              "DDL in SQLite is automatically transactional. Explicit transactions are supported but not required for single statements.",
            );
          }

          // PRAGMA writable_schema
          if (/^PRAGMA(?:\s+|(?=['"`[]))(?:['"`[]?\w+['"`\]]?\s*\.\s*)?['"`[]?writable_schema['"`\]]?(?:\s*=\s*|\s*\(\s*)['"`]?(?:1|ON|TRUE|YES)['"`]?(?:\s*\)|(?:\s|$|;))/i.test(noCommentsPart)) {
            addRisk(
              "critical",
              "corruption",
              "Enabling PRAGMA writable_schema allows direct modification of sqlite_master, which can permanently corrupt the database.",
              "Do not use writable_schema unless recovering a corrupted database.",
            );
          }

          // sqlite_master direct modification
          if (/^(?:UPDATE(?:\s+OR\s+\w+)?(?:\s+|(?=['"`[]))|(?:INSERT|REPLACE)(?:\s+OR\s+\w+)?(?:\s+INTO)?(?:\s+|(?=['"`[]))|DELETE(?:\s+FROM)?(?:\s+|(?=['"`[])))(?:['"`[]?\w+['"`\]]?\s*\.\s*)?['"`[]?(?:sqlite_master|sqlite_schema|sqlite_temp_master|sqlite_temp_schema)['"`\]]?(?:\s|\(|$|(?<=["'`\]]))/i.test(effectiveNoCommentsPart)) {
            addRisk(
              "critical",
              "corruption",
              "Directly modifying sqlite_master can permanently corrupt the database schema.",
              "Use standard DDL statements (CREATE, ALTER, DROP) instead.",
            );
          }
        } // close parts loop
        } // close statements loop

        return {
          success: true,
          risks,
          summary: {
            totalStatements: totalParsedStatements,
            totalRisks: risks.length,
            highestRisk,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
