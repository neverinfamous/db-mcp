/**
 * Create Table Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  CreateTableSchema,
  CreateTableOutputSchema,
} from "../../schemas/schema.js";
import { unwrapCreateTableParams } from "../../schemas/schema/tables-preprocess.js";
import {
  isSpatialiteSystemTable,
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
} from "./system-filters.js";
import {
  buildColumnDefinitions,
  buildTableConstraints,
} from "./tables-create-helpers.js";

/**
 * Create a new table
 */
export function createCreateTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_table",
    description:
      "Create a new table in the database with specified columns and constraints. Idempotent if ifNotExists is set to true.",
    group: "schema",
    inputSchema: CreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateTableSchema.parse(
          resolveAliases(unwrapCreateTableParams(params), {
            tableName: "table",
            name: "table",
            tbl: "table",
            database: "schema",
            db: "schema",
            alias: "schema",
            temp: "temporary",
          }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let explicitSchema: string | undefined;
      if (input.schema !== undefined) {
        try {
          try {
            explicitSchema = await resolveExplicitSchema(adapter, input.schema);
          } catch (err: unknown) {
            const rawSchemaTrimmed = unquoteIdentifier(input.schema.trim()).trim();
            if (
              (err instanceof ResourceNotFoundError ||
                (err instanceof ValidationError && rawSchemaTrimmed !== "")) &&
              parseTableReference(input.table).schema === undefined
            ) {
              try {
                const swappedSchema = await resolveExplicitSchema(
                  adapter,
                  input.table,
                );
                const originalSchema = input.schema;
                explicitSchema = swappedSchema;
                input = {
                  ...input,
                  schema: swappedSchema,
                  table: originalSchema,
                };
              } catch {
                throw err;
              }
            } else {
              throw err;
            }
          }
          if (input.temporary && explicitSchema.toLowerCase() !== "temp") {
            throw new ValidationError(
              `Conflicting schema definitions: cannot specify temporary: true with schema '${input.schema}'`,
            );
          }
        } catch (err: unknown) {
          return { ...formatHandlerError(err), sql: "" };
        }
      }

      // Validate and resolve table name (including dotted, leading-dot, and schema-qualified names)
      let safeTable: string;
      let parsed: { schema?: string; table: string };
      let rawUnquotedTable: string;
      try {
        rawUnquotedTable = unquoteIdentifier(input.table);
        if (rawUnquotedTable.trim() === "") {
          throw new Error("Identifier cannot be empty or whitespace");
        }
        quoteSingleIdentifier(rawUnquotedTable);
        quoteIdentifier(input.table);

        const trimmedInputTable = input.table.trim();
        const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedInputTable);
        parsed = parseTableReference(input.table);
        if (parsed.schema?.trim() === "") {
          if (
            parsed.schema === "" &&
            trimmedInputTable.startsWith(".") &&
            rawUnquotedTable.slice(1).trim() !== "" &&
            (entirelyQuoted ||
              (!/^[.\s]+$/.test(rawUnquotedTable) &&
                !rawUnquotedTable.endsWith(".") &&
                !rawUnquotedTable.includes("..")))
          ) {
            parsed = { table: rawUnquotedTable };
          } else {
            throw new Error("Schema or table name cannot be empty");
          }
        } else if (
          parsed.schema !== undefined &&
          !entirelyQuoted &&
          /^[.\s]+$/.test(parsed.schema)
        ) {
          throw new Error("Schema or table name cannot be empty");
        }
        const dotIdx =
          parsed.schema !== undefined ? trimmedInputTable.indexOf(".") : -1;
        const tablePartQuoted =
          dotIdx >= 0 &&
          isEntirelyQuotedIdentifier(trimmedInputTable.slice(dotIdx + 1).trim());
        if (
          parsed.table.trim() === "" ||
          (!entirelyQuoted &&
            !tablePartQuoted &&
            (/^[.\s]+$/.test(parsed.table) ||
              (parsed.schema !== undefined && parsed.table.startsWith(".")) ||
              parsed.table.endsWith(".") ||
              parsed.table.includes("..")))
        ) {
          throw new Error("Table name cannot be empty or whitespace");
        }
      } catch (err: unknown) {
        const truncatedTable =
          input.table.length > 50
            ? input.table.substring(0, 50) + "..."
            : input.table;
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name '${truncatedTable}': ${err instanceof Error ? err.message : String(err)}`,
            ),
          ),
          sql: "",
        };
      }

      try {
        if (explicitSchema !== undefined) {
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const schemas = await getDatabaseSchemas(adapter);
              if (
                schemas.some(
                  (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
                )
              ) {
                throw new ValidationError(
                  `Conflicting schema definitions: '${input.schema}' vs '${parsed.schema}'`,
                );
              }
              parsed = { schema: explicitSchema, table: rawUnquotedTable };
            } else {
              parsed = { schema: explicitSchema, table: parsed.table };
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
          }
        } else if (input.temporary) {
          if (
            parsed.schema !== undefined &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            const schemas = await getDatabaseSchemas(adapter);
            if (
              schemas.some(
                (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
              )
            ) {
              throw new ValidationError(
                `Conflicting schema definitions: cannot specify temporary: true with schema '${parsed.schema}'`,
              );
            }
            parsed = { schema: "temp", table: rawUnquotedTable };
          } else {
            parsed = { schema: "temp", table: parsed.table };
          }
        } else if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
          let resolvedToMainLiteral = false;
          try {
            const mainCheck = await adapter.executeQuery(
              "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
              [rawUnquotedTable],
            );
            if ((mainCheck.rows?.length ?? 0) > 0) {
              parsed = { table: rawUnquotedTable };
              resolvedToMainLiteral = true;
            }
          } catch {
            // ignore
          }
          if (!resolvedToMainLiteral && parsed.schema) {
            let knownSchemas: string[];
            try {
              knownSchemas = await getDatabaseSchemas(adapter);
            } catch {
              knownSchemas = ["main", "temp"];
            }
            const matchedDb = knownSchemas.find(
              (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
            );
            if (matchedDb === undefined) {
              // Unquoted `prefix.name` with an unattached prefix: reject instead of
              // silently creating a main table literally named "prefix.name".
              throw databaseNotFoundError(
                parsed.schema,
                dottedNameSuggestion(parsed.schema, parsed.table),
              );
            }
            parsed = { schema: matchedDb, table: parsed.table };
          }
        }

        if (
          parsed.table.toLowerCase().startsWith("sqlite_") ||
          unquoteIdentifier(parseTableReference(parsed.table).table)
            .trim()
            .toLowerCase()
            .startsWith("sqlite_")
        ) {
          throw new ValidationError(
            `Invalid table name '${input.table}': Table names starting with 'sqlite_' are reserved for internal use`,
          );
        }

        safeTable = parsed.schema
          ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
          : quoteSingleIdentifier(parsed.table);
      } catch (err: unknown) {
        return { ...formatHandlerError(err), sql: "" };
      }

      if (isSpatialiteSystemTable(parsed.table)) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot create system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          sql: "",
        };
      }

      // Check if table or view already exists in target schema
      let tableExisted = false;
      const targetSchemaLower = parsed.schema?.toLowerCase() ?? "main";
      const targetMaster =
        targetSchemaLower === "temp"
          ? "sqlite_temp_master"
          : targetSchemaLower === "main"
            ? "sqlite_master"
            : `${quoteSingleIdentifier(parsed.schema ?? "main")}.sqlite_master`;
      try {
        const existsResult = await adapter.executeQuery(
          `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
          [parsed.table],
        );
        const existingType = existsResult.rows?.[0]?.["type"];
        if (existingType === "view") {
          return {
            ...formatHandlerError(
              new ResourceNotFoundError(
                `view "${parsed.table}" already exists`,
                "VIEW_ALREADY_EXISTS",
                {
                  suggestion:
                    "View already exists. Use replace: true or drop the existing view first.",
                  resourceType: "view",
                  resourceName: parsed.table,
                },
              ),
            ),
            sql: "",
          };
        }
        if (existingType === "table" && input.ifNotExists) {
          tableExisted = true;
        }
      } catch {
        // If querying sqlite_master fails (e.g. unknown schema), assume it doesn't exist
      }

      let columnDefs: string[];
      let seenColNamesLower: Set<string>;
      let hasColumnPrimaryKey: boolean;
      try {
        const colResult = await buildColumnDefinitions(adapter, input);
        columnDefs = colResult.columnDefs;
        seenColNamesLower = colResult.seenColNamesLower;
        hasColumnPrimaryKey = colResult.hasColumnPrimaryKey;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let tableConstraints: string[];
      try {
        tableConstraints = await buildTableConstraints(
          adapter,
          input,
          parsed,
          seenColNamesLower,
          hasColumnPrimaryKey,
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(
            error instanceof ValidationError ||
              error instanceof ResourceNotFoundError
              ? error
              : new ValidationError(error instanceof Error ? error.message : String(error)),
          ),
          sql: "",
        };
      }

      const allDefs = [...columnDefs, ...tableConstraints];
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";

      const tableOptions: string[] = [];
      if (input.withoutRowid) tableOptions.push("WITHOUT ROWID");
      if (input.strict) tableOptions.push("STRICT");
      const optionsSuffix = tableOptions.length > 0 ? ` ${tableOptions.join(", ")}` : "";

      const sql = `CREATE TABLE ${ifNotExists}${safeTable} (\n  ${allDefs.join(",\n  ")}\n)${optionsSuffix}`;

      try {
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: tableExisted
            ? `Table '${input.table}' already exists (no changes made)`
            : `Table '${input.table}' created successfully`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql };
      }
    },
  };
}
