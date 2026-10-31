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
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  resolveExplicitSchema,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  ListConstraintsSchema,
  ListConstraintsOutputSchema,
} from "../../schemas/schema.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  collectUniqueIndexes,
  groupForeignKeys,
  parseCheckConstraints,
} from "./constraints-helpers.js";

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
                let shouldSwap = (checkRes.rows?.length ?? 0) > 0;
                if (!shouldSwap) {
                  const unquotedTbl = unquoteIdentifier(input.table);
                  const mainRes = await adapter.executeReadQuery(
                    "SELECT 1 FROM main.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
                    [unquotedTbl],
                  );
                  const tempRes = await adapter.executeReadQuery(
                    "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?",
                    [unquotedTbl],
                  );
                  shouldSwap =
                    (mainRes.rows?.length ?? 0) === 0 &&
                    (tempRes.rows?.length ?? 0) === 0;
                }
                if (shouldSwap) {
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

        if (!found && entirelyQuoted) {
          const parsedUnquoted = parseTableReference(rawUnquotedTable);
          if (
            parsedUnquoted.schema !== undefined &&
            parsedUnquoted.schema !== "" &&
            parsedUnquoted.table.trim() !== ""
          ) {
            const matchedQuotedDb = searchOrder.find(
              (d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
            );
            if (matchedQuotedDb !== undefined) {
              if (
                resolvedInputSchema !== undefined &&
                matchedQuotedDb.toLowerCase() !==
                  resolvedInputSchema.toLowerCase()
              ) {
                throw new ValidationError(
                  `Conflicting schema definitions: '${input.schema}' vs '${parsedUnquoted.schema}'`,
                );
              }
              const res = await adapter.executeReadQuery(
                `SELECT name, type FROM ${quoteSingleIdentifier(matchedQuotedDb)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
                [parsedUnquoted.table],
              );
              if (res.rows && res.rows.length > 0 && res.rows[0]) {
                const row = res.rows[0];
                resolvedSchema = matchedQuotedDb;
                schemaPrefix = `${quoteSingleIdentifier(matchedQuotedDb)}.`;
                actualTableName = rowString(row, "name");
                resourceType = rowString(row, "type");
                tableStr = quoteSingleIdentifier(actualTableName);
                found = true;
              }
            }
          }
        }

        if (!found) {
          if (parsedSchema !== undefined && matchedDb === undefined) {
            throw databaseNotFoundError(
              parsedSchema,
              dottedNameSuggestion(parsedSchema, baseTable),
            );
          }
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

        // 2. Extract foreign keys (composite FKs grouped by id)
        const fkResult = await adapter.executeReadQuery(
          `PRAGMA ${schemaPrefix}foreign_key_list(${tableStr})`,
        );
        const foreignKeys = groupForeignKeys(fkResult.rows ?? []);

        // 3. Extract unique indexes with origin / partial metadata
        const uniqueIndexes = await collectUniqueIndexes(
          adapter,
          actualTableName,
          resolvedSchema,
          schemaPrefix,
        );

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
          checkConstraints,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
