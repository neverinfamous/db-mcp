/**
 * List Triggers Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  dottedNameSuggestion,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  getDatabaseSchemas,
  resolveExplicitSchema,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  ListTriggersSchema,
  ListTriggersValidationSchema,
  ListTriggersCodeModeValidationSchema,
  ListTriggersOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { parseTriggerDetails } from "./triggers-helpers.js";
import { resolveSwappedSchemaAndTable } from "./constraints-helpers.js";

export function createListTriggersTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_triggers",
    description:
      "List database triggers. Optionally filter by associated table name. Shows trigger name, table, event type (INSERT/UPDATE/DELETE), timing (BEFORE/AFTER/INSTEAD OF), and full SQL definition.",
    group: "schema",
    inputSchema: ListTriggersSchema,
    outputSchema: ListTriggersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Triggers"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const queryParams: unknown[] = [];
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        let input = isCodeMode
          ? ListTriggersCodeModeValidationSchema.parse(params)
          : ListTriggersValidationSchema.parse(params);

        let schemaPrefix: string | null = null;
        let actualTableName: string | undefined = input.table;
        // Schema an unqualified table reference resolved to (temp → main → attached).
        // Used to scope the cross-schema query so same-named tables in other
        // attached databases don't leak their triggers into the result.
        let resolvedTableSchema: string | null = null;

        if (input.schema !== undefined) {
          if (isCodeMode && input.table !== undefined) {
            try {
              const swapped = await resolveSwappedSchemaAndTable(
                adapter,
                input.schema,
                input.table,
              );
              schemaPrefix = swapped.resolvedInputSchema;
              input = {
                ...input,
                table: swapped.tableInput,
                schema: swapped.schemaInput,
              };
              actualTableName = swapped.tableInput;
            } catch (error: unknown) {
              return formatHandlerError(error);
            }
          } else {
            try {
              schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
            } catch (error: unknown) {
              return formatHandlerError(error);
            }
          }
        }

        if (input.table !== undefined) {
          if (typeof input.table !== "string" || input.table.trim() === "") {
            return formatHandlerError(
              new ValidationError(`Invalid table name '${input.table}': must be a non-empty string`),
            );
          }

          try {
            validateTargetIdentifier(input.table, "Table");
          } catch (err: unknown) {
            const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
            const reason = err instanceof Error ? err.message : "must be a valid identifier";
            return formatHandlerError(
              new ValidationError(`Invalid table name '${truncatedTable}': ${reason}`),
            );
          }

          const trimmedTableInput = input.table.trim();
          const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTableInput);
          const parsed = parseTableReference(trimmedTableInput);
          const knownSchemas = await getDatabaseSchemas(adapter);
          const hasKnownTableSchema =
            !entirelyQuoted &&
            parsed.schema !== undefined &&
            parsed.schema !== "" &&
            knownSchemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase());

          if (
            schemaPrefix !== null &&
            hasKnownTableSchema &&
            parsed.schema !== undefined &&
            parsed.schema.toLowerCase() !== schemaPrefix.toLowerCase()
          ) {
            const literalCandidate = `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(trimmedTableInput))}`;
            try {
              const resolvedLiteral = await validateTableExists(adapter, literalCandidate, isCodeMode);
              actualTableName = resolvedLiteral.table;
              schemaPrefix = resolvedLiteral.schema;
            } catch {
              if (schemaPrefix.toLowerCase() === "temp") {
                try {
                  const resolvedMain = await validateTableExists(adapter, trimmedTableInput, isCodeMode);
                  actualTableName = resolvedMain.table;
                } catch (err: unknown) {
                  return formatHandlerError(err);
                }
              } else {
                return formatHandlerError(
                  new ValidationError(
                    `Schema mismatch: table schema '${parsed.schema}' does not match schema '${schemaPrefix}'`,
                  ),
                );
              }
            }
          } else {
            const tableRefToValidate =
              schemaPrefix !== null && !hasKnownTableSchema
                ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(trimmedTableInput))}`
                : trimmedTableInput;
            const rawTableForError = input.table;
            const normalizeTableNotFoundError = (err: unknown): unknown =>
              err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND"
                ? new ResourceNotFoundError(
                    `Table '${rawTableForError}' does not exist`,
                    "TABLE_NOT_FOUND",
                    {
                      suggestion:
                        "Table not found. Run sqlite_list_tables to see available tables.",
                      resourceType: "table",
                      resourceName: rawTableForError,
                    },
                  )
                : err;

            try {
              const resolved = await validateTableExists(adapter, tableRefToValidate, isCodeMode);
              actualTableName = resolved.table;
              resolvedTableSchema = resolved.schema;
              const unquotedRawTable = unquoteIdentifier(trimmedTableInput);
              if (
                schemaPrefix !== null ||
                (!entirelyQuoted &&
                  parsed.schema !== undefined &&
                  parsed.schema !== "" &&
                  resolved.table.toLowerCase() === parsed.table.toLowerCase()) ||
                (entirelyQuoted &&
                  resolved.table.toLowerCase() !== unquotedRawTable.toLowerCase())
              ) {
                schemaPrefix = resolved.schema;
              }
            } catch (error: unknown) {
              if (
                error instanceof ResourceNotFoundError &&
                schemaPrefix !== null &&
                schemaPrefix.toLowerCase() === "temp" &&
                !hasKnownTableSchema
              ) {
                try {
                  const resolvedFallback = await validateTableExists(adapter, trimmedTableInput, isCodeMode);
                  actualTableName = resolvedFallback.table;
                } catch {
                  return formatHandlerError(normalizeTableNotFoundError(error));
                }
              } else if (
                error instanceof ResourceNotFoundError &&
                entirelyQuoted
              ) {
                const parsedUnquoted = parseTableReference(
                  unquoteIdentifier(trimmedTableInput),
                );
                const unquotedSchemaMatched =
                  parsedUnquoted.schema !== undefined &&
                  parsedUnquoted.schema !== "" &&
                  parsedUnquoted.table.trim() !== ""
                    ? knownSchemas.find(
                        (s) =>
                          s.toLowerCase() ===
                          parsedUnquoted.schema?.toLowerCase(),
                      )
                    : undefined;
                if (
                  unquotedSchemaMatched !== undefined &&
                  (schemaPrefix === null ||
                    schemaPrefix.toLowerCase() ===
                      unquotedSchemaMatched.toLowerCase() ||
                    schemaPrefix.toLowerCase() === "temp")
                ) {
                  try {
                    const resolvedUnquoted = await validateTableExists(
                      adapter,
                      `${quoteSingleIdentifier(unquotedSchemaMatched)}.${quoteSingleIdentifier(parsedUnquoted.table)}`,
                      isCodeMode,
                    );
                    actualTableName = resolvedUnquoted.table;
                    if (schemaPrefix?.toLowerCase() !== "temp") {
                      schemaPrefix = resolvedUnquoted.schema;
                    }
                  } catch {
                    return formatHandlerError(normalizeTableNotFoundError(error));
                  }
                } else if (
                  unquotedSchemaMatched !== undefined &&
                  schemaPrefix !== null
                ) {
                  return formatHandlerError(
                    new ValidationError(
                      `Schema mismatch: table schema '${unquotedSchemaMatched}' does not match schema '${schemaPrefix}'`,
                    ),
                  );
                } else if (
                  isCodeMode &&
                  schemaPrefix === null &&
                  parsed.schema === undefined
                ) {
                  const cleanTarget = unquoteIdentifier(trimmedTableInput).trim();
                  const matchedDb = knownSchemas.find(
                    (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
                  );
                  if (matchedDb !== undefined) {
                    schemaPrefix = matchedDb;
                    actualTableName = undefined;
                  } else {
                    return formatHandlerError(normalizeTableNotFoundError(error));
                  }
                } else {
                  return formatHandlerError(normalizeTableNotFoundError(error));
                }
              } else if (
                isCodeMode &&
                error instanceof ResourceNotFoundError &&
                schemaPrefix === null &&
                parsed.schema === undefined
              ) {
                const cleanTarget = unquoteIdentifier(trimmedTableInput).trim();
                const matchedDb = knownSchemas.find(
                  (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
                );
                if (matchedDb !== undefined) {
                  schemaPrefix = matchedDb;
                  actualTableName = undefined;
                } else {
                  return formatHandlerError(normalizeTableNotFoundError(error));
                }
              } else if (
                error instanceof ResourceNotFoundError &&
                schemaPrefix === null &&
                !entirelyQuoted &&
                parsed.schema !== undefined &&
                parsed.schema !== "" &&
                !hasKnownTableSchema
              ) {
                return formatHandlerError(
                  databaseNotFoundError(
                    parsed.schema,
                    dottedNameSuggestion(parsed.schema, parsed.table),
                  ),
                );
              } else {
                return formatHandlerError(normalizeTableNotFoundError(error));
              }
            }
          }
        }

        let sql = "";

        if (schemaPrefix) {
          if (schemaPrefix.toLowerCase() === "temp") {
            sql = "SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'";
          } else {
            sql = `SELECT '${schemaPrefix.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'trigger'`;
          }
          if (actualTableName) {
            sql += " AND tbl_name = ? COLLATE NOCASE";
            queryParams.push(actualTableName);
          }
          sql += " ORDER BY tbl_name, name";
        } else {
          const allSchemas = await getDatabaseSchemas(adapter);
          // An unqualified table resolves to exactly one schema; only that schema's
          // triggers (plus TEMP triggers, which may target non-temp tables) apply.
          const scopeSchema = actualTableName !== undefined ? resolvedTableSchema : null;
          const schemas =
            scopeSchema !== null && scopeSchema !== ""
              ? allSchemas.filter(
                  (s) =>
                    s.toLowerCase() === scopeSchema.toLowerCase() ||
                    s.toLowerCase() === "temp",
                )
              : allSchemas;
          const queries = schemas.map((schema) => {
            if (schema.toLowerCase() === "temp") {
              return `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'`;
            }
            return `SELECT '${schema.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'trigger'`;
          });

          sql = `SELECT schema_name, name, tbl_name, sql FROM (\n  ${queries.join("\n  UNION ALL\n  ")}\n) WHERE 1=1`;

          if (actualTableName) {
            sql += " AND tbl_name = ? COLLATE NOCASE";
            queryParams.push(actualTableName);
          }
          sql += " ORDER BY tbl_name, name";
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        const rows = result.rows ?? [];
        const shadowBySchema = new Map<string, Set<string>>();
        if (input.excludeSystemTriggers && rows.length > 0) {
          for (const row of rows) {
            const schemaName = rowString(row, "schema_name");
            const schemaKey = schemaName.toLowerCase();
            if (schemaName !== "" && !shadowBySchema.has(schemaKey)) {
              shadowBySchema.set(
                schemaKey,
                await collectShadowTablesInSchema(adapter, schemaName),
              );
            }
          }
        }

        const triggers: {
          name: string;
          table: string;
          event: string;
          timing: string;
          sql: string;
        }[] = [];

        for (const row of rows) {
          const schemaKey = rowString(row, "schema_name").toLowerCase();
          const tblName = rowString(row, "tbl_name");
          if (
            input.excludeSystemTriggers &&
            (isSpatialiteSystemTable(tblName) ||
              (shadowBySchema.get(schemaKey)?.has(tblName.toLowerCase()) ?? false) ||
              (actualTableName === undefined && tblName.toLowerCase().startsWith("_mcp_")))
          ) {
            continue;
          }

          const triggerName = rowString(row, "name");
          if (
            input.excludeSystemTriggers &&
            (isSpatialiteSystemTrigger(triggerName) ||
              triggerName.toLowerCase().startsWith("_mcp_"))
          ) {
            continue;
          }

          const triggerSql = rowString(row, "sql");
          const { event, timing } = parseTriggerDetails(triggerSql);
          triggers.push({
            name: triggerName,
            table: tblName,
            event,
            timing,
            sql: triggerSql,
          });
        }

        return {
          success: true,
          count: triggers.length,
          triggers,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
