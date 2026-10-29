/**
 * Trigger Management Tools
 *
 * List, create, and drop database triggers.
 * Parses trigger DDL to extract event type and timing.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write, destructive } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  dottedNameSuggestion,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  getDatabaseSchemas,
  resolveExplicitSchema,
  resolveScopedTableRef,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateColumnsExist, validateTableExists } from "../column-validation.js";
import { validateTriggerPseudoRowReferences } from "./trigger-reference-validation.js";
import {
  ListTriggersSchema,
  ListTriggersOutputSchema,
  CreateTriggerSchema,
  CreateTriggerOutputSchema,
  DropTriggerSchema,
  DropTriggerOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";

function parseTriggerDetails(sql: string): { event: string; timing: string } {
  let cleanSql = "";
  let inString = false;
  let stringChar = "";
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const char = sql[i];
    const nextChar = sql[i + 1] || "";

    if (inLineComment) {
      if (char === "\n" || char === "\r") {
        inLineComment = false;
        cleanSql += " ";
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        i++;
        cleanSql += " ";
      }
      continue;
    }

    if (!inString) {
      if (char === "-" && nextChar === "-") {
        inLineComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "/" && nextChar === "*") {
        inBlockComment = true;
        i++;
        cleanSql += " ";
        continue;
      }
      if (char === "'" || char === '"' || char === "`" || char === "[") {
        inString = true;
        stringChar = char === "[" ? "]" : char;
        cleanSql += char;
        continue;
      }
    } else {
      if (char === stringChar) {
        if ((char === "'" || char === '"' || char === "`" || char === "]") && nextChar === char) {
          cleanSql += char + char;
          i++;
          continue;
        }
        inString = false;
      }
    }

    cleanSql += char;
  }

  const identToken = `(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|\`(?:[^\`]|\`\`)*\`|\\[(?:[^\\]]|\\]\\])*\\]|[^\\s."'\\\`[\\].]+)`;
  const regex = new RegExp(
    `CREATE\\s+(?:TEMP\\s+|TEMPORARY\\s+)?TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${identToken}(?:\\s*\\.\\s*${identToken})?\\s*(BEFORE|AFTER|INSTEAD\\s+OF)?\\s*(DELETE|INSERT|UPDATE)\\b`,
    "is",
  );
  const match = regex.exec(cleanSql);
  if (match) {
    const timing = match[1]
      ? match[1].toUpperCase().replace(/\s+/g, " ")
      : "BEFORE";
    const event = match[2] ? match[2].toUpperCase() : "UNKNOWN";
    return { timing, event };
  }
  return { timing: "BEFORE", event: "UNKNOWN" };
}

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const queryParams: unknown[] = [];
        let input = ListTriggersSchema.parse(params);

        let schemaPrefix: string | null = null;
        let actualTableName: string | undefined = input.table;
        // Schema an unqualified table reference resolved to (temp → main → attached).
        // Used to scope the cross-schema query so same-named tables in other
        // attached databases don't leak their triggers into the result.
        let resolvedTableSchema: string | null = null;

        if (input.schema !== undefined) {
          try {
            schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
          } catch (error: unknown) {
            if (
              error instanceof ResourceNotFoundError &&
              input.table !== undefined
            ) {
              try {
                const swappedSchema = await resolveExplicitSchema(
                  adapter,
                  input.table,
                );
                const swappedTableCandidate = input.schema;
                const checkRef = `${quoteSingleIdentifier(swappedSchema)}.${quoteSingleIdentifier(unquoteIdentifier(swappedTableCandidate))}`;
                await validateTableExists(adapter, checkRef);
                schemaPrefix = swappedSchema;
                input = {
                  ...input,
                  table: swappedTableCandidate,
                  schema: swappedSchema,
                };
                actualTableName = swappedTableCandidate;
              } catch {
                return formatHandlerError(error);
              }
            } else {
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

          const entirelyQuoted = isEntirelyQuotedIdentifier(input.table.trim());
          const parsed = parseTableReference(input.table);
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
            const literalCandidate = `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(input.table))}`;
            try {
              const resolvedLiteral = await validateTableExists(adapter, literalCandidate);
              actualTableName = resolvedLiteral.table;
              schemaPrefix = resolvedLiteral.schema;
            } catch {
              if (schemaPrefix.toLowerCase() === "temp") {
                try {
                  const resolvedMain = await validateTableExists(adapter, input.table);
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
                ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(input.table))}`
                : input.table;

            try {
              const resolved = await validateTableExists(adapter, tableRefToValidate);
              actualTableName = resolved.table;
              resolvedTableSchema = resolved.schema;
              if (
                schemaPrefix !== null ||
                (!entirelyQuoted &&
                  parsed.schema !== undefined &&
                  parsed.schema !== "" &&
                  resolved.table.toLowerCase() === parsed.table.toLowerCase())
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
                  const resolvedFallback = await validateTableExists(adapter, input.table);
                  actualTableName = resolvedFallback.table;
                } catch {
                  return formatHandlerError(error);
                }
              } else if (
                error instanceof ResourceNotFoundError &&
                entirelyQuoted
              ) {
                const parsedUnquoted = parseTableReference(
                  unquoteIdentifier(input.table.trim()),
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
                    );
                    actualTableName = resolvedUnquoted.table;
                    if (schemaPrefix?.toLowerCase() !== "temp") {
                      schemaPrefix = resolvedUnquoted.schema;
                    }
                  } catch {
                    return formatHandlerError(error);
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
                } else if (schemaPrefix === null && parsed.schema === undefined) {
                  const cleanTarget = unquoteIdentifier(input.table.trim()).trim();
                  const matchedDb = knownSchemas.find(
                    (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
                  );
                  if (matchedDb !== undefined) {
                    schemaPrefix = matchedDb;
                    actualTableName = undefined;
                  } else {
                    return formatHandlerError(error);
                  }
                } else {
                  return formatHandlerError(error);
                }
              } else if (
                error instanceof ResourceNotFoundError &&
                schemaPrefix === null &&
                parsed.schema === undefined
              ) {
                const cleanTarget = unquoteIdentifier(input.table.trim()).trim();
                const matchedDb = knownSchemas.find(
                  (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
                );
                if (matchedDb !== undefined) {
                  schemaPrefix = matchedDb;
                  actualTableName = undefined;
                } else {
                  return formatHandlerError(error);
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
                return formatHandlerError(error);
              }
            }
          }
        }

        let sql = "";

        if (schemaPrefix) {
          if (schemaPrefix.toLowerCase() === "temp") {
            sql = "SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'";
          } else {
            sql = `SELECT name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'trigger'`;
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
              return `SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'`;
            }
            return `SELECT name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'trigger'`;
          });

          sql = `SELECT name, tbl_name, sql FROM (\n  ${queries.join("\n  UNION ALL\n  ")}\n) WHERE 1=1`;

          if (actualTableName) {
            sql += " AND tbl_name = ? COLLATE NOCASE";
            queryParams.push(actualTableName);
          }
          sql += " ORDER BY tbl_name, name";
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const triggers: {
          name: string;
          table: string;
          event: string;
          timing: string;
          sql: string;
        }[] = [];

        for (const row of result.rows ?? []) {
          const tblName = rowString(row, "tbl_name");
          if (
            input.excludeSystemTriggers &&
            (isSpatialiteSystemTable(tblName) ||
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

/**
 * Create a new trigger
 */
export function createCreateTriggerTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_trigger",
    description:
      "Create a database trigger that fires on INSERT, UPDATE, or DELETE events. Supports BEFORE/AFTER/INSTEAD OF timing, column-specific UPDATE triggers, and WHEN conditions. Use for audit trails, updated_at timestamps, FTS5 sync, and data validation.",
    group: "schema",
    inputSchema: CreateTriggerSchema,
    outputSchema: CreateTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Create Trigger"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateTriggerSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let explicitSchema: string | undefined;
      if (input.schema !== undefined) {
        try {
          explicitSchema = await resolveExplicitSchema(adapter, input.schema);
        } catch (error: unknown) {
          if (error instanceof ResourceNotFoundError) {
            try {
              const swappedSchema = await resolveExplicitSchema(
                adapter,
                input.name,
              );
              const swappedTriggerName = input.schema;
              await resolveScopedTableRef(adapter, input.table, swappedSchema);
              explicitSchema = swappedSchema;
              input = {
                ...input,
                name: swappedTriggerName,
                schema: swappedSchema,
              };
            } catch {
              return { ...formatHandlerError(error), sql: "" };
            }
          } else {
            return { ...formatHandlerError(error), sql: "" };
          }
        }
      }

      // Validate trigger name
      try {
        validateTargetIdentifier(input.name, "Trigger");
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const truncatedName = input.name.length > 50 ? input.name.substring(0, 50) + "..." : input.name;
        return {
          ...formatHandlerError(new ValidationError(`Invalid trigger name '${truncatedName}': ${msg}`)),
          sql: "",
        };
      }

      const rawUnquotedTrigger = unquoteIdentifier(input.name);
      const entirelyQuotedTrigger = isEntirelyQuotedIdentifier(input.name.trim());
      const parsedName = parseTableReference(input.name);
      const parsedUnquotedName = entirelyQuotedTrigger
        ? parseTableReference(rawUnquotedTrigger)
        : undefined;
      let actualTriggerName = parsedName.schema === "" ? rawUnquotedTrigger : parsedName.table;
      let triggerSchema = parsedName.schema !== undefined && parsedName.schema !== "" ? parsedName.schema : undefined;

      const knownSchemas =
        triggerSchema !== undefined ||
        explicitSchema !== undefined ||
        (parsedUnquotedName?.schema !== undefined && parsedUnquotedName.schema !== "")
          ? await getDatabaseSchemas(adapter)
          : [];
      const isKnownSchema = (s: string): boolean =>
        knownSchemas.some((k) => k.toLowerCase() === s.toLowerCase());

      if (
        entirelyQuotedTrigger &&
        triggerSchema === undefined &&
        parsedUnquotedName?.schema !== undefined &&
        parsedUnquotedName.schema !== "" &&
        parsedUnquotedName.table.trim() !== "" &&
        isKnownSchema(parsedUnquotedName.schema) &&
        (explicitSchema === undefined ||
          explicitSchema.toLowerCase() === parsedUnquotedName.schema.toLowerCase())
      ) {
        triggerSchema = parsedUnquotedName.schema;
        actualTriggerName = parsedUnquotedName.table;
      }

      if (explicitSchema !== undefined) {
        if (
          triggerSchema !== undefined &&
          triggerSchema.toLowerCase() !== explicitSchema.toLowerCase()
        ) {
          let literalExistsInSchema = false;
          if (input.ifNotExists) {
            const checkSql =
              explicitSchema.toLowerCase() === "temp"
                ? `SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
                : `SELECT 1 FROM ${quoteSingleIdentifier(explicitSchema)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
            try {
              const literalRes = await adapter.executeReadQuery(checkSql, [rawUnquotedTrigger]);
              literalExistsInSchema = (literalRes.rows?.length ?? 0) > 0;
            } catch {
              // Ignore fallback query error
            }
          }
          if (!literalExistsInSchema && isKnownSchema(triggerSchema)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Schema mismatch: trigger schema '${triggerSchema}' does not match schema '${explicitSchema}'`,
                ),
              ),
              sql: "",
            };
          }
          actualTriggerName = rawUnquotedTrigger;
        }
        triggerSchema = explicitSchema;
      } else if (triggerSchema !== undefined && !isKnownSchema(triggerSchema)) {
        if (input.ifNotExists) {
          const checkSchemas = knownSchemas.map((s) =>
            s.toLowerCase() === "temp"
              ? `SELECT 1 FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
              : `SELECT 1 FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`,
          );
          try {
            const literalRes = await adapter.executeReadQuery(
              checkSchemas.join(" UNION ALL "),
              Array.from({ length: knownSchemas.length }, () => rawUnquotedTrigger),
            );
            if ((literalRes.rows?.length ?? 0) > 0) {
              actualTriggerName = rawUnquotedTrigger;
              triggerSchema = undefined;
            }
          } catch {
            // Ignore fallback query error
          }
        }
        if (triggerSchema !== undefined) {
          return {
            ...formatHandlerError(databaseNotFoundError(triggerSchema)),
            sql: "",
          };
        }
      }

      if (input.temporary && triggerSchema !== undefined) {
        if (triggerSchema.toLowerCase() === "temp") {
          triggerSchema = undefined;
        } else {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Temporary triggers cannot have a schema qualifier (remove '${triggerSchema}.' from name).`,
                "VALIDATION_ERROR",
              ),
            ),
            sql: "",
          };
        }
      }

      const unquotedTriggeredCandidate =
        parsedUnquotedName?.schema !== undefined &&
        parsedUnquotedName.schema !== "" &&
        isKnownSchema(parsedUnquotedName.schema)
          ? parsedUnquotedName.table
          : undefined;

      if (
        isSpatialiteSystemTrigger(actualTriggerName) ||
        isSpatialiteSystemTrigger(rawUnquotedTrigger) ||
        (unquotedTriggeredCandidate !== undefined &&
          isSpatialiteSystemTrigger(unquotedTriggeredCandidate))
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(`Cannot create trigger with system prefix: '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
          ),
          sql: "",
        };
      }

      if (
        actualTriggerName.toLowerCase().startsWith("sqlite_") ||
        rawUnquotedTrigger.toLowerCase().startsWith("sqlite_") ||
        unquotedTriggeredCandidate?.toLowerCase().startsWith("sqlite_") === true
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Names starting with 'sqlite_' are reserved for internal SQLite use. Choose a different name.",
              "RESERVED_NAME",
            ),
          ),
          sql: "",
        };
      }

      // Validate table name
      let quotedTable: string;
      try {
        validateTargetIdentifier(input.table, "Table");
        quotedTable = quoteIdentifier(input.table);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
        return {
          ...formatHandlerError(new ValidationError(`Invalid table name '${truncatedTable}': ${msg}`)),
          sql: "",
        };
      }

      const parsedTable = parseTableReference(input.table);
      const explicitTargetSchema =
        !input.temporary &&
        triggerSchema !== undefined &&
        triggerSchema.toLowerCase() !== "temp"
          ? triggerSchema
          : undefined;

      // Verify table exists (resolving literal dotted tables in explicitTargetSchema before reporting schema mismatch)
      let resolvedTable: { schema: string; table: string; tableRefToValidate: string };
      try {
        resolvedTable = await resolveScopedTableRef(adapter, input.table, explicitTargetSchema);
      } catch (error: unknown) {
        // If the table only exists in another schema, report the schema mismatch
        // instead of a misleading TABLE_NOT_FOUND.
        if (
          explicitTargetSchema !== undefined &&
          error instanceof ResourceNotFoundError &&
          error.code === "TABLE_NOT_FOUND"
        ) {
          try {
            const elsewhere = await resolveScopedTableRef(adapter, input.table);
            if (elsewhere.schema.toLowerCase() !== explicitTargetSchema.toLowerCase()) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Schema mismatch: trigger schema '${explicitTargetSchema}' does not match table schema '${elsewhere.schema}' (table '${input.table}' only exists in '${elsewhere.schema}')`,
                    "VALIDATION_ERROR",
                    {
                      suggestion: `Qualify the trigger name with '${elsewhere.schema}.' or omit the schema prefix; a trigger must live in the same schema as its table.`,
                    },
                  ),
                ),
                sql: "",
              };
            }
          } catch {
            // Table genuinely missing everywhere — fall through to the original error
          }
        }
        return { ...formatHandlerError(error), sql: "" };
      }
      const tableRefToValidate = resolvedTable.tableRefToValidate;

      if (
        !input.temporary &&
        triggerSchema !== undefined &&
        triggerSchema.toLowerCase() !== "temp" &&
        resolvedTable.schema.toLowerCase() !== triggerSchema.toLowerCase()
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Schema mismatch: trigger schema '${triggerSchema}' does not match table schema '${resolvedTable.schema}'`,
            ),
          ),
          sql: "",
        };
      }

      const actualTableName = resolvedTable.table;
      if (
        actualTableName.toLowerCase().startsWith("sqlite_") ||
        isSpatialiteSystemTable(actualTableName)
      ) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot create trigger on system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          sql: "",
        };
      }

      const entirelyQuotedTable = isEntirelyQuotedIdentifier(input.table.trim());
      const schemaPrefix: string | null =
        parsedTable.schema !== undefined &&
        parsedTable.schema !== "" &&
        parsedTable.schema.toLowerCase() === resolvedTable.schema.toLowerCase()
          ? parsedTable.schema
          : entirelyQuotedTable &&
              actualTableName !== parsedTable.table &&
              resolvedTable.schema !== ""
            ? resolvedTable.schema
            : null;
      if (actualTableName !== parsedTable.table) {
        quotedTable =
          schemaPrefix !== null
            ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(actualTableName)}`
            : quoteSingleIdentifier(actualTableName);
      }

      let pragmaQuery = "SELECT schema, type, wr FROM pragma_table_list(?) WHERE type IN ('table', 'view', 'virtual', 'shadow')";
      const pragmaParams: string[] = [actualTableName];
      const targetSchemaForType = resolvedTable.schema || schemaPrefix;
      if (targetSchemaForType) {
        pragmaQuery += " AND LOWER(schema) = LOWER(?)";
        pragmaParams.push(targetSchemaForType);
      }

      const typeCheck = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
      let selectedTargetRow: Record<string, unknown> | undefined;
      if (targetSchemaForType) {
        selectedTargetRow = typeCheck.rows?.[0];
      } else {
        const rows = typeCheck.rows ?? [];
        const tempRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "temp");
        const mainRow = rows.find((r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "main");
        selectedTargetRow = tempRow ?? mainRow ?? rows[0];
      }
      const targetType = selectedTargetRow ? rowString(selectedTargetRow, "type") : "";
      const isWithoutRowid =
        selectedTargetRow !== undefined &&
        (selectedTargetRow["wr"] === 1 || selectedTargetRow["wr"] === "1");
      if (input.timing === "INSTEAD OF" && targetType !== "view") {
        return {
          ...formatHandlerError(
            new ValidationError("INSTEAD OF triggers can only be created on views, not tables", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // BEFORE/AFTER triggers only work on tables
      if (input.timing !== "INSTEAD OF" && targetType === "view") {
        return {
          ...formatHandlerError(
            new ValidationError("BEFORE and AFTER triggers can only be created on tables, not views", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // Cannot create triggers on virtual tables
      if (targetType === "virtual") {
        return {
          ...formatHandlerError(new ValidationError("Cannot create triggers on virtual tables", "SQLITE_LIMITATION")),
          sql: "",
        };
      }

      // Cannot create triggers on shadow tables
      if (targetType === "shadow") {
        return {
          ...formatHandlerError(
            new ValidationError("Cannot create triggers on virtual table shadow tables", "SQLITE_LIMITATION"),
          ),
          sql: "",
        };
      }

      // Column-specific triggers only valid for UPDATE and columns must exist
      let resolvedColumns: string[] = [];
      if (input.columns && input.columns.length > 0) {
        if (input.event !== "UPDATE") {
          return {
            ...formatHandlerError(
              new ValidationError("'columns' can only be specified for UPDATE triggers", "VALIDATION_ERROR"),
            ),
            sql: "",
          };
        }

        try {
          const validated = await validateColumnsExist(adapter, tableRefToValidate, input.columns);
          // Deduplicate case-insensitively (UPDATE OF name, NAME → UPDATE OF name)
          const seen = new Set<string>();
          resolvedColumns = validated.filter((col) => {
            const key = col.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        } catch (error: unknown) {
          return { ...formatHandlerError(error), sql: "" };
        }
      }

      // Normalize and validate optional WHEN clause
      let normalizedWhenClause: string | undefined;
      if (input.whenClause !== undefined && input.whenClause.trim() !== "") {
        if (input.whenClause.includes("\x00")) {
          return {
            ...formatHandlerError(new ValidationError("WHEN clause cannot contain null bytes")),
            sql: "",
          };
        }
        normalizedWhenClause = input.whenClause.trim().replace(/^WHEN(?:\s+|(?=\()|$)/i, "").trim();
        if (normalizedWhenClause === "") {
          return {
            ...formatHandlerError(new ValidationError("WHEN clause cannot be empty")),
            sql: "",
          };
        }

        let wString = false, wDouble = false, wBacktick = false, wBracket = false;
        let wLineComment = false, wBlockComment = false;
        let wParenDepth = 0;
        let hasWhenContent = false;
        for (let i = 0; i < normalizedWhenClause.length; i++) {
          const c = normalizedWhenClause[i];
          const next = normalizedWhenClause[i + 1] || "";

          if (wLineComment) { if (c === "\n") wLineComment = false; continue; }
          if (wBlockComment) { if (c === "*" && next === "/") { wBlockComment = false; i++; } continue; }

          if (wString) { if (c === "'") { if (next === "'") i++; else wString = false; } continue; }
          if (wDouble) { if (c === '"') { if (next === '"') i++; else wDouble = false; } continue; }
          if (wBacktick) { if (c === "`") { if (next === "`") i++; else wBacktick = false; } continue; }
          if (wBracket) { if (c === "]") wBracket = false; continue; }

          if (c === "-" && next === "-") { wLineComment = true; i++; continue; }
          if (c === "/" && next === "*") { wBlockComment = true; i++; continue; }

          if (c === "'") { wString = true; hasWhenContent = true; continue; }
          if (c === '"') { wDouble = true; hasWhenContent = true; continue; }
          if (c === "`") { wBacktick = true; hasWhenContent = true; continue; }
          if (c === "[") { wBracket = true; hasWhenContent = true; continue; }

          if (c === "(") { wParenDepth++; hasWhenContent = true; continue; }
          if (c === ")") {
            wParenDepth--;
            if (wParenDepth < 0) {
              return {
                ...formatHandlerError(new ValidationError("Invalid WHEN clause: unbalanced parentheses")),
                sql: "",
              };
            }
            hasWhenContent = true;
            continue;
          }
          if (c === ";") {
            return {
              ...formatHandlerError(
                new ValidationError("Invalid WHEN clause: cannot contain semicolons outside string literals"),
              ),
              sql: "",
            };
          }
          if (c && c.trim() !== "") {
            hasWhenContent = true;
          }
        }

        if (wString || wDouble || wBacktick || wBracket || wBlockComment) {
          return {
            ...formatHandlerError(new ValidationError("Invalid WHEN clause: unclosed quote or block comment")),
            sql: "",
          };
        }
        if (wParenDepth !== 0) {
          return {
            ...formatHandlerError(new ValidationError("Invalid WHEN clause: unbalanced parentheses")),
            sql: "",
          };
        }
        if (!hasWhenContent) {
          return {
            ...formatHandlerError(new ValidationError("WHEN clause cannot be empty")),
            sql: "",
          };
        }
      }

      // Validate body is not empty or comment/semicolon-only
      if (input.body.includes("\x00")) {
        return {
          ...formatHandlerError(new ValidationError("Trigger body cannot contain null bytes")),
          sql: "",
        };
      }
      const body = input.body.trim();
      if (!body) {
        return {
          ...formatHandlerError(new ValidationError("Trigger body cannot be empty")),
          sql: "",
        };
      }

      let inString = false, inDoubleQuote = false, inBacktick = false, inBracket = false;
      let inLineComment = false, inBlockComment = false;
      let lastSignificantChar = "";
      let hasStatementContent = false;

      for (let i = 0; i < body.length; i++) {
        const c = body[i];
        const next = body[i + 1] || "";

        if (inLineComment) { if (c === "\n") inLineComment = false; continue; }
        if (inBlockComment) { if (c === "*" && next === "/") { inBlockComment = false; i++; } continue; }

        if (inString) { if (c === "'") { if (next === "'") i++; else inString = false; } continue; }
        if (inDoubleQuote) { if (c === '"') { if (next === '"') i++; else inDoubleQuote = false; } continue; }
        if (inBacktick) { if (c === "`") { if (next === "`") i++; else inBacktick = false; } continue; }
        if (inBracket) { if (c === "]") inBracket = false; continue; }

        if (c === "-" && next === "-") { inLineComment = true; i++; continue; }
        if (c === "/" && next === "*") { inBlockComment = true; i++; continue; }

        if (c === "'") { inString = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === '"') { inDoubleQuote = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === "`") { inBacktick = true; lastSignificantChar = c; hasStatementContent = true; continue; }
        if (c === "[") { inBracket = true; lastSignificantChar = c; hasStatementContent = true; continue; }

        if (c && c.trim() !== "") {
          lastSignificantChar = c;
          if (c !== ";") {
            hasStatementContent = true;
          }
        }
      }

      if (inString || inDoubleQuote || inBacktick || inBracket || inBlockComment) {
        return {
          ...formatHandlerError(new ValidationError("Invalid trigger body: unclosed quote or block comment")),
          sql: "",
        };
      }

      if (!hasStatementContent) {
        return {
          ...formatHandlerError(new ValidationError("Trigger body cannot be empty")),
          sql: "",
        };
      }

      // Reject NEW/OLD references SQLite would only fail on at fire time
      // (unknown columns, OLD in INSERT triggers, NEW in DELETE triggers).
      try {
        await validateTriggerPseudoRowReferences(adapter, {
          event: input.event,
          table: actualTableName,
          schema: resolvedTable.schema,
          displayTable: input.table,
          allowImplicitRowid: targetType === "table" && !isWithoutRowid,
          sources: [
            { label: "WHEN clause", sql: normalizedWhenClause },
            { label: "trigger body", sql: body },
          ],
        });
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Check if trigger already exists (when using IF NOT EXISTS)
      let triggerExisted = false;
      if (input.ifNotExists) {
        const triggerTargetSchema = input.temporary
          ? "temp"
          : (triggerSchema ?? schemaPrefix ?? (resolvedTable.schema || "main"));
        let existingTable: string | undefined;
        try {
          const checkQuery =
            triggerTargetSchema.toLowerCase() === "temp"
              ? `SELECT tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
              : `SELECT tbl_name FROM ${quoteSingleIdentifier(triggerTargetSchema)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
          const existsResult = await adapter.executeReadQuery(checkQuery, [actualTriggerName]);
          if (existsResult.rows !== undefined && existsResult.rows.length > 0 && existsResult.rows[0]) {
            triggerExisted = true;
            existingTable = rowString(existsResult.rows[0], "tbl_name");
          }
        } catch {
          // If existence check query fails, continue to executeQuery
        }

        if (
          triggerExisted &&
          existingTable !== undefined &&
          existingTable.toLowerCase() !== actualTableName.toLowerCase()
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Trigger '${actualTriggerName}' already exists on table '${existingTable}' (cannot create on '${actualTableName}')`,
                "TRIGGER_EXISTS_ON_DIFFERENT_TABLE",
              ),
            ),
            sql: "",
          };
        }
      }

      try {
        // Build CREATE TRIGGER SQL
        const parts: string[] = ["CREATE"];
        if (input.temporary) parts.push("TEMP");
        parts.push("TRIGGER");
        if (input.ifNotExists) parts.push("IF NOT EXISTS");

        const effectiveTriggerSchema =
          !input.temporary &&
          triggerSchema === undefined &&
          resolvedTable.schema !== "" &&
          resolvedTable.schema.toLowerCase() !== "main" &&
          resolvedTable.schema.toLowerCase() !== "temp"
            ? resolvedTable.schema
            : triggerSchema;

        const quotedName =
          effectiveTriggerSchema === undefined
            ? quoteSingleIdentifier(actualTriggerName)
            : `${quoteSingleIdentifier(effectiveTriggerSchema)}.${quoteSingleIdentifier(actualTriggerName)}`;
        parts.push(quotedName);
        parts.push(input.timing);

        // Event with optional column list
        if (resolvedColumns.length > 0) {
          const quotedCols = resolvedColumns.map((col) => quoteSingleIdentifier(col));
          parts.push(`${input.event} OF ${quotedCols.join(", ")}`);
        } else {
          parts.push(input.event);
        }

        parts.push("ON", quotedTable);

        if (input.forEachRow) {
          parts.push("FOR EACH ROW");
        }

        if (normalizedWhenClause !== undefined) {
          parts.push(`WHEN ${normalizedWhenClause}`);
        }

        parts.push("BEGIN");

        const needsSemicolon = body.length > 0 && lastSignificantChar !== ";";
        parts.push(needsSemicolon ? `${body}\n;` : body);
        parts.push("END");

        const sql = parts.join("\n");
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: triggerExisted
            ? `Trigger '${input.name}' already exists (no changes made)`
            : `Trigger '${input.name}' created on table '${input.table}'`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}

/**
 * Drop a trigger
 */
export function createDropTriggerTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_trigger",
    description: "Drop (delete) a database trigger. This is irreversible.",
    group: "schema",
    inputSchema: DropTriggerSchema,
    outputSchema: DropTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Trigger"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DropTriggerSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!input.name || typeof input.name !== "string") {
        return formatHandlerError(
          new ValidationError(`Invalid trigger name '${input.name}': must be a non-empty string`),
        );
      }

      try {
        validateTargetIdentifier(input.name, "Trigger");
      } catch (err: unknown) {
        const truncatedName = input.name.length > 50 ? input.name.substring(0, 50) + "..." : input.name;
        const reason = err instanceof Error ? err.message : "must be a valid identifier";
        return formatHandlerError(new ValidationError(`Invalid trigger name '${truncatedName}': ${reason}`));
      }

      let rawUnquotedTrigger = unquoteIdentifier(input.name);
      let entirelyQuoted = isEntirelyQuotedIdentifier(input.name.trim());
      let parsed = parseTableReference(input.name);
      let actualTriggerName = entirelyQuoted || parsed.schema === "" ? rawUnquotedTrigger : parsed.table;
      let schemaPrefix =
        !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
          ? parsed.schema
          : null;

      if (isSpatialiteSystemTrigger(actualTriggerName) || isSpatialiteSystemTrigger(rawUnquotedTrigger)) {
        return formatHandlerError(
          new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
        );
      }

      const schemas = await getDatabaseSchemas(adapter);
      const isKnownSchema = (s: string): boolean =>
        schemas.some((k) => k.toLowerCase() === s.toLowerCase());
      const buildSchemaQuery = (s: string): string =>
        s.toLowerCase() === "temp"
          ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
          : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
      const buildAllSchemasQuery = (): string =>
        schemas.map(buildSchemaQuery).join(" UNION ALL ");

      if (input.schema !== undefined) {
        try {
          validateTargetIdentifier(input.schema, "Schema");
        } catch (err: unknown) {
          const reason = err instanceof Error ? err.message : "must be a valid identifier";
          return formatHandlerError(new ValidationError(`Invalid schema name '${input.schema}': ${reason}`));
        }
        let rawSchema = unquoteIdentifier(input.schema).trim();
        if (!isKnownSchema(rawSchema) && schemaPrefix === null && rawSchema !== "") {
          const triggerAsSchema = schemas.find(
            (s) => s.toLowerCase() === rawUnquotedTrigger.trim().toLowerCase(),
          );
          if (triggerAsSchema !== undefined) {
            const existsInSwapped = await adapter.executeReadQuery(
              buildSchemaQuery(triggerAsSchema),
              [rawSchema],
            );
            const existsAsTrigger = await adapter.executeReadQuery(
              buildAllSchemasQuery(),
              Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
            );
            if (
              (existsInSwapped.rows?.length ?? 0) > 0 ||
              (existsAsTrigger.rows?.length ?? 0) === 0
            ) {
              const swappedTriggerInput = input.schema;
              input = {
                ...input,
                name: swappedTriggerInput,
                schema: triggerAsSchema,
              };
              rawUnquotedTrigger = unquoteIdentifier(swappedTriggerInput);
              entirelyQuoted = isEntirelyQuotedIdentifier(swappedTriggerInput.trim());
              parsed = parseTableReference(swappedTriggerInput);
              actualTriggerName =
                entirelyQuoted || parsed.schema === ""
                  ? rawUnquotedTrigger
                  : parsed.table;
              schemaPrefix =
                !entirelyQuoted &&
                parsed.schema !== undefined &&
                parsed.schema !== ""
                  ? parsed.schema
                  : null;
              rawSchema = triggerAsSchema;
              if (
                isSpatialiteSystemTrigger(actualTriggerName) ||
                isSpatialiteSystemTrigger(rawUnquotedTrigger)
              ) {
                return formatHandlerError(
                  new ValidationError(
                    `Cannot drop system trigger '${input.name}'`,
                    "SYSTEM_TRIGGER_PROTECTED",
                  ),
                );
              }
            }
          }
        }
        if (!isKnownSchema(rawSchema)) {
          return formatHandlerError(databaseNotFoundError(rawSchema));
        }
        if (schemaPrefix !== null && schemaPrefix.toLowerCase() !== rawSchema.toLowerCase()) {
          const literalInSchema = await adapter.executeReadQuery(buildSchemaQuery(rawSchema), [rawUnquotedTrigger]);
          if ((literalInSchema.rows?.length ?? 0) > 0) {
            actualTriggerName = rawUnquotedTrigger;
          } else if (isKnownSchema(schemaPrefix)) {
            return formatHandlerError(
              new ValidationError(`Schema mismatch: trigger schema '${schemaPrefix}' does not match schema '${rawSchema}'`),
            );
          } else {
            actualTriggerName = rawUnquotedTrigger;
          }
        }
        schemaPrefix = rawSchema;
      } else if (schemaPrefix !== null && !isKnownSchema(schemaPrefix)) {
        const literalRes = await adapter.executeReadQuery(
          buildAllSchemasQuery(),
          Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
        );
        if ((literalRes.rows?.length ?? 0) > 0) {
          actualTriggerName = rawUnquotedTrigger;
          schemaPrefix = null;
        } else {
          return formatHandlerError(databaseNotFoundError(schemaPrefix));
        }
      }

      if (
        actualTriggerName.toLowerCase().startsWith("sqlite_") ||
        rawUnquotedTrigger.toLowerCase().startsWith("sqlite_")
      ) {
        return formatHandlerError(
          new ValidationError(
            "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
            "RESERVED_NAME",
          ),
        );
      }

      const checkQuery = schemaPrefix ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
      const queryParams = schemaPrefix ? [actualTriggerName] : Array.from({ length: schemas.length }, () => actualTriggerName);

      let triggerCheck;
      try {
        triggerCheck = await adapter.executeReadQuery(checkQuery, queryParams);
      } catch (error: unknown) {
        if (error instanceof Error && (error.message.includes(".sqlite_master' not found") || error.message.includes(".sqlite_master"))) {
          return formatHandlerError(databaseNotFoundError(String(schemaPrefix)));
        }
        return formatHandlerError(error);
      }
      if ((triggerCheck.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
        const fallbackQuery = input.schema !== undefined ? buildSchemaQuery(schemaPrefix) : buildAllSchemasQuery();
        const fallbackParams =
          input.schema !== undefined ? [rawUnquotedTrigger] : Array.from({ length: schemas.length }, () => rawUnquotedTrigger);
        const literalRes = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
        if ((literalRes.rows?.length ?? 0) > 0) {
          triggerCheck = literalRes;
          actualTriggerName = rawUnquotedTrigger;
          if (input.schema === undefined) schemaPrefix = null;
        }
      }
      if ((triggerCheck.rows?.length ?? 0) === 0 && entirelyQuoted) {
        const parsedUnquoted = parseTableReference(rawUnquotedTrigger);
        if (
          parsedUnquoted.schema !== undefined &&
          parsedUnquoted.schema !== "" &&
          parsedUnquoted.table.trim() !== "" &&
          isKnownSchema(parsedUnquoted.schema)
        ) {
          if (
            input.schema !== undefined &&
            parsedUnquoted.schema.toLowerCase() !== schemaPrefix?.toLowerCase()
          ) {
            return formatHandlerError(
              new ValidationError(
                `Schema mismatch: trigger schema '${parsedUnquoted.schema}' does not match schema '${schemaPrefix}'`,
              ),
            );
          }
          if (isSpatialiteSystemTrigger(parsedUnquoted.table)) {
            return formatHandlerError(
              new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
            );
          }
          if (parsedUnquoted.table.toLowerCase().startsWith("sqlite_")) {
            return formatHandlerError(
              new ValidationError(
                "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
                "RESERVED_NAME",
              ),
            );
          }
          const schemaRes = await adapter.executeReadQuery(buildSchemaQuery(parsedUnquoted.schema), [parsedUnquoted.table]);
          if ((schemaRes.rows?.length ?? 0) > 0) {
            triggerCheck = schemaRes;
            actualTriggerName = parsedUnquoted.table;
            schemaPrefix = parsedUnquoted.schema;
          }
        }
      }

      const rows = triggerCheck.rows ?? [];
      const triggerExists = rows.length > 0;
      const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
      const resolvedSchema = schemaPrefix ?? (triggerExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

      if (triggerExists && selectedRow) {
        const targetTblName = rowString(selectedRow, "tbl_name");
        if (
          isSpatialiteSystemTable(targetTblName) ||
          targetTblName.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
            new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
          );
        }
      }

      if (!triggerExists) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Trigger '${input.name}' does not exist (no changes made)`,
          };
        }
        return formatHandlerError(
          new ResourceNotFoundError(`Trigger '${input.name}' does not exist`, "TRIGGER_NOT_FOUND", {
            suggestion: "Trigger not found. Run sqlite_list_triggers to see available triggers.",
            resourceType: "trigger",
            resourceName: input.name,
          }),
        );
      }

      try {
        const fullTriggerName = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTriggerName)}`
          : quoteSingleIdentifier(actualTriggerName);
        const ifExistsClause = input.ifExists ? "IF EXISTS " : "";
        await adapter.executeQuery(`DROP TRIGGER ${ifExistsClause}${fullTriggerName}`);

        return {
          success: true,
          message: `Trigger '${input.name}' dropped successfully`,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
