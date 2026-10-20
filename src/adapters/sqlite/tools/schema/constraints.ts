/**
 * List Constraints Tool
 *
 * Aggregates all constraint information for a given table:
 * primary keys, foreign keys, unique indexes, and CHECK constraints.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  isEntirelyQuotedIdentifier,
  resolveExplicitSchema,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  ListConstraintsSchema,
  ListConstraintsOutputSchema,
} from "../../schemas/schema.js";
import { SQLITE_PRAGMA_INDEX_UNIQUE } from "../../../../constants/sqlite-pragmas.js";
import { rowNumber, rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";

/**
 * Parse CHECK constraints from a CREATE TABLE DDL string.
 * Extracts inline and table-level CHECK(...) clauses.
 */
function parseCheckConstraints(ddl: string): string[] {
  const checks: string[] = [];
  let i = 0;
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  while (i < ddl.length) {
    const char = ddl[i] ?? "";
    const nextChar = i + 1 < ddl.length ? (ddl[i + 1] ?? "") : "";

    if (inLineComment) {
      if (char === "\n") {
        inLineComment = false;
      }
      i++;
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (inString) {
      if (char === stringChar) {
        if (stringChar !== "]" && nextChar === stringChar) {
          i += 2; // skip escaped quote
          continue;
        }
        inString = false;
      }
      i++;
      continue;
    }

    // Check for comment start
    if (char === "-" && nextChar === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (char === "/" && nextChar === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }

    // Check for string / identifier start
    if (char === "'" || char === '"' || char === "`" || char === "[") {
      inString = true;
      stringChar = char === "[" ? "]" : char;
      i++;
      continue;
    }

    // Outside comments and strings: look for \bCHECK\b
    const prevChar = i > 0 ? (ddl[i - 1] ?? "") : "";
    const isWordCharBefore = prevChar !== "" && /[a-zA-Z0-9_]/.test(prevChar);
    if (!isWordCharBefore && ddl.slice(i, i + 5).toUpperCase() === "CHECK") {
      const charAfter = i + 5 < ddl.length ? (ddl[i + 5] ?? "") : "";
      const isWordCharAfter = charAfter !== "" && /[a-zA-Z0-9_]/.test(charAfter);
      if (!isWordCharAfter) {
        // Found CHECK keyword. Find the opening parenthesis '('
        let j = i + 5;
        let cInLineComment = false;
        let cInBlockComment = false;
        while (j < ddl.length) {
          const char = ddl[j] ?? "";
          const nextChar = j + 1 < ddl.length ? (ddl[j + 1] ?? "") : "";
          if (cInLineComment) {
            if (char === "\n") cInLineComment = false;
          } else if (cInBlockComment) {
            if (char === "*" && nextChar === "/") {
              cInBlockComment = false;
              j++;
            }
          } else {
            if (char === "-" && nextChar === "-") {
              cInLineComment = true;
              j++;
            } else if (char === "/" && nextChar === "*") {
              cInBlockComment = true;
              j++;
            } else if (!/\s/.test(char)) {
              break;
            }
          }
          j++;
        }
        if (j < ddl.length && ddl[j] === "(") {
          let parenCount = 1;
          let k = j + 1;
          let pInString = false;
          let pStringChar = "";
          let pInLineComment = false;
          let pInBlockComment = false;

          while (k < ddl.length && parenCount > 0) {
            const pChar = ddl[k] ?? "";
            const pNextChar = k + 1 < ddl.length ? (ddl[k + 1] ?? "") : "";

            if (pInLineComment) {
              if (pChar === "\n") pInLineComment = false;
            } else if (pInBlockComment) {
              if (pChar === "*" && pNextChar === "/") {
                pInBlockComment = false;
                k++;
              }
            } else if (pInString) {
              if (pChar === pStringChar) {
                if (pStringChar !== "]" && pNextChar === pStringChar) {
                  k += 2;
                  continue;
                }
                pInString = false;
              }
              k++;
              continue;
            } else {
              if (pChar === "-" && pNextChar === "-") {
                pInLineComment = true;
                k++;
              } else if (pChar === "/" && pNextChar === "*") {
                pInBlockComment = true;
                k++;
              } else if (pChar === "'" || pChar === '"' || pChar === "`" || pChar === "[") {
                pInString = true;
                pStringChar = pChar === "[" ? "]" : pChar;
              } else if (pChar === "(") {
                parenCount++;
              } else if (pChar === ")") {
                parenCount--;
              }
            }
            k++;
          }

          if (parenCount === 0) {
            checks.push(ddl.slice(j + 1, k - 1).trim());
            i = k;
            continue;
          }
        }
      }
    }

    i++;
  }

  return checks;
}

export function createListConstraintsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_list_constraints",
    description:
      "List all constraints for a table: primary key columns, foreign keys, unique indexes, and CHECK constraints. Provides a unified view of table integrity rules.",
    group: "schema",
    inputSchema: ListConstraintsSchema,
    outputSchema: ListConstraintsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Constraints"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = ListConstraintsSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        let resolvedInputSchema: string | undefined;
        if (input.schema !== undefined) {
          try {
            resolvedInputSchema = await resolveExplicitSchema(
              adapter,
              input.schema,
            );
          } catch (error: unknown) {
            if (error instanceof ResourceNotFoundError) {
              try {
                const swappedSchema = await resolveExplicitSchema(
                  adapter,
                  input.table,
                );
                const swappedTableCandidate = input.schema;
                const checkRes = await adapter.executeReadQuery(
                  `SELECT 1 FROM ${quoteSingleIdentifier(swappedSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
                  [unquoteIdentifier(swappedTableCandidate)],
                );
                if ((checkRes.rows?.length ?? 0) > 0) {
                  resolvedInputSchema = swappedSchema;
                  input = {
                    ...input,
                    table: swappedTableCandidate,
                    schema: swappedSchema,
                  };
                } else {
                  throw error;
                }
              } catch {
                throw error;
              }
            } else {
              throw error;
            }
          }
        }

        try {
          validateTargetIdentifier(input.table, "Table");
        } catch (err: unknown) {
          const truncatedTable =
            input.table.length > 50
              ? input.table.substring(0, 50) + "..."
              : input.table;
          const reason =
            err instanceof Error ? err.message : "must be a valid identifier";
          return formatHandlerError(
            new ValidationError(
              `Invalid table name '${truncatedTable}': ${reason}`,
            ),
          );
        }

        const entirelyQuoted = isEntirelyQuotedIdentifier(input.table.trim());
        const parsed = parseTableReference(input.table);
        const rawUnquotedTable = unquoteIdentifier(input.table);
        const parsedSchema =
          !entirelyQuoted &&
          parsed.schema !== undefined &&
          parsed.schema !== ""
            ? parsed.schema
            : undefined;
        const explicitSchema = resolvedInputSchema ?? parsedSchema;
        const baseTable =
          entirelyQuoted || parsed.schema === ""
            ? rawUnquotedTable
            : parsed.table;

        let schemaPrefix = "";
        let tableStr = quoteSingleIdentifier(baseTable);
        let quotedTableStr = `'${baseTable.replace(/'/g, "''")}'`;
        let resolvedSchema: string | undefined;
        let actualTableName = baseTable;
        let resourceType = "table";

        // Determine actual schema
        const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
        const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
        const searchOrder = dbs.includes("temp")
          ? ["temp", ...dbs.filter((d) => d !== "temp")]
          : ["temp", ...dbs];
        let found = false;

        if (
          resolvedInputSchema !== undefined &&
          parsedSchema !== undefined &&
          parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
        ) {
          const literalRes = await adapter.executeReadQuery(
            `SELECT name, type FROM ${quoteSingleIdentifier(resolvedInputSchema)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [rawUnquotedTable],
          );
          if (literalRes.rows && literalRes.rows.length > 0 && literalRes.rows[0]) {
            const row = literalRes.rows[0];
            resolvedSchema = resolvedInputSchema;
            schemaPrefix = `${quoteSingleIdentifier(resolvedInputSchema)}.`;
            actualTableName = rowString(row, "name");
            resourceType = rowString(row, "type");
            tableStr = quoteSingleIdentifier(actualTableName);
            quotedTableStr = `'${actualTableName.replace(/'/g, "''")}'`;
            found = true;
          } else if (
            searchOrder.some(
              (d) => d.toLowerCase() === parsedSchema.toLowerCase(),
            )
          ) {
            throw new ValidationError(
              `Conflicting schema definitions: '${input.schema}' vs '${parsedSchema}'`,
            );
          }
        }

        const matchedDb =
          explicitSchema !== undefined
            ? searchOrder.find(
                (d) => d.toLowerCase() === explicitSchema.toLowerCase(),
              )
            : undefined;

        if (!found && explicitSchema !== undefined && matchedDb !== undefined) {
          const candidatesInMatched =
            resolvedInputSchema !== undefined &&
            parsedSchema !== undefined &&
            parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
              ? [rawUnquotedTable]
              : rawUnquotedTable !== baseTable
                ? [baseTable, rawUnquotedTable]
                : [baseTable];
          for (const candidate of candidatesInMatched) {
            const res = await adapter.executeReadQuery(
              `SELECT name, type FROM ${quoteSingleIdentifier(matchedDb)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
              [candidate],
            );
            if (res.rows && res.rows.length > 0) {
              const row = res.rows[0];
              if (row) {
                resolvedSchema = matchedDb;
                schemaPrefix = `${quoteSingleIdentifier(matchedDb)}.`;
                actualTableName = rowString(row, "name");
                resourceType = rowString(row, "type");
                tableStr = quoteSingleIdentifier(actualTableName);
                quotedTableStr = `'${actualTableName.replace(/'/g, "''")}'`;
                found = true;
                break;
              }
            }
          }
        }

        if (!found && resolvedInputSchema === undefined) {
          const candidateNames =
            explicitSchema !== undefined
              ? [rawUnquotedTable]
              : [baseTable];
          for (const candidate of candidateNames) {
            for (const db of searchOrder) {
              try {
                const res = await adapter.executeReadQuery(
                  `SELECT name, type FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
                  [candidate],
                );
                if (res.rows && res.rows.length > 0) {
                  const row = res.rows[0];
                  if (row) {
                    resolvedSchema = db;
                    schemaPrefix = `${quoteSingleIdentifier(db)}.`;
                    actualTableName = rowString(row, "name");
                    resourceType = rowString(row, "type");
                    tableStr = quoteSingleIdentifier(actualTableName);
                    quotedTableStr = `'${actualTableName.replace(/'/g, "''")}'`;
                    found = true;
                    break;
                  }
                }
              } catch {
                // Ignore if temp or attached db sqlite_master cannot be queried
              }
            }
            if (found) break;
          }
        }

        if (!found) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' does not exist`,
            "TABLE_NOT_FOUND",
            {
              suggestion:
                "Table not found. Run sqlite_list_tables to see available tables.",
              resourceType: "table",
              resourceName: input.table,
            },
          );
        }
        
        if (resourceType === "view") {
          return {
            success: true,
            table: input.table,
            primaryKey: [],
            foreignKeys: [],
            uniqueIndexes: [],
            uniqueConstraints: [],
            checkConstraints: [],
          };
        }
        
        const tableCheck = await adapter.executeReadQuery(
          `PRAGMA ${schemaPrefix}table_info(${tableStr})`,
        );

        // 1. Extract primary key columns from PRAGMA table_info
        const rows = tableCheck.rows ?? [];
        const filteredRows: Record<string, unknown>[] = [];
        for (const row of rows) {
          if (rowNumber(row, "pk") > 0) {
            filteredRows.push(row);
          }
        }
        filteredRows.sort((a, b) => rowNumber(a, "pk") - rowNumber(b, "pk"));
        
        const primaryKey: string[] = [];
        for (const r of filteredRows) {
          primaryKey.push(rowString(r, "name"));
        }

        // 2. Extract foreign keys from PRAGMA foreign_key_list
        const fkResult = await adapter.executeReadQuery(
          `PRAGMA ${schemaPrefix}foreign_key_list(${tableStr})`,
        );
        const foreignKeys = (fkResult.rows ?? []).map((row) => ({
          id: rowNumber(row, "id"),
          table: rowString(row, "table"),
          from: rowString(row, "from"),
          to: rowStringOrNull(row, "to"),
          onUpdate: rowString(row, "on_update"),
          onDelete: rowString(row, "on_delete"),
        }));

        // 3. Extract unique indexes via PRAGMA index_list + PRAGMA index_info
        const uniqueIndexes: { name: string; columns: string[] }[] = [];

        try {
          const batchedIndexQuery = `
            SELECT l.name as indexName, i.name as colName
            FROM pragma_index_list(${quotedTableStr}) l
            JOIN pragma_index_info(l.name) i
            WHERE l."unique" = 1
            ORDER BY l.name, i.seqno
          `;
          let batchedResult;
          if (resolvedSchema !== undefined) {
             batchedResult = await adapter.executeReadQuery(`
               SELECT l.name as indexName, i.name as colName
               FROM pragma_index_list(${quotedTableStr}, '${resolvedSchema.replace(/'/g, "''")}') l
               JOIN pragma_index_info(l.name, '${resolvedSchema.replace(/'/g, "''")}') i
               WHERE l."unique" = 1
               ORDER BY l.name, i.seqno
             `);
          } else {
             batchedResult = await adapter.executeReadQuery(batchedIndexQuery);
          }
          
          const grouped = new Map<string, { name: string; columns: string[] }>();
          for (const row of batchedResult.rows ?? []) {
            const indexName = rowString(row, "indexName");
            let currentIndex = grouped.get(indexName);
            if (currentIndex === undefined) {
              currentIndex = { name: indexName, columns: [] };
              grouped.set(indexName, currentIndex);
            }
            if (typeof row["colName"] === "string") {
              currentIndex.columns.push(row["colName"]);
            } else {
              currentIndex.columns.push("<expression>");
            }
          }
          uniqueIndexes.push(...grouped.values());
        } catch {
          // Fallback if table-valued function isn't supported
          const indexResult = await adapter.executeReadQuery(
            `PRAGMA ${schemaPrefix}index_list(${tableStr})`,
          );
          
          const indexRows = indexResult.rows ?? [];
          for (const indexRow of indexRows) {
            const isUnique = rowNumber(indexRow, "unique") === SQLITE_PRAGMA_INDEX_UNIQUE;
            if (!isUnique) continue;

            const indexName = rowString(indexRow, "name");
            const infoResult = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}index_info(${quoteSingleIdentifier(indexName)})`,
            );
            const columns = (infoResult.rows ?? [])
              .sort((a, b) => rowNumber(a, "seqno") - rowNumber(b, "seqno"))
              .map((row) => (typeof row["name"] === "string" ? row["name"] : "<expression>"));

            uniqueIndexes.push({ name: indexName, columns });
          }
        }

        // 4. Parse CHECK constraints from DDL
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table' AND name COLLATE NOCASE = ?`,
          [actualTableName],
        );
        const ddl = rowString(ddlResult.rows?.[0], "sql");
        const checkConstraints = parseCheckConstraints(ddl);

        return {
          success: true,
          table: input.table,
          primaryKey,
          foreignKeys,
          uniqueIndexes,
          uniqueConstraints: uniqueIndexes,
          checkConstraints,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
