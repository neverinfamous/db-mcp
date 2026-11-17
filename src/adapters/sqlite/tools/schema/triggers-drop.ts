/**
 * Drop Trigger Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  getDatabaseSchemas,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  DropTriggerSchema,
  DropTriggerValidationSchema,
  DropTriggerCodeModeValidationSchema,
  DropTriggerOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? DropTriggerCodeModeValidationSchema.parse(params)
          : DropTriggerValidationSchema.parse(params);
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

      const trimmedTriggerInput = input.name.trim();
      let rawUnquotedTrigger = unquoteIdentifier(trimmedTriggerInput);
      let entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTriggerInput);
      let parsed = parseTableReference(trimmedTriggerInput);
      let actualTriggerName = entirelyQuoted || parsed.schema === "" ? rawUnquotedTrigger : parsed.table;
      let schemaPrefix =
        !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
          ? parsed.schema
          : null;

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
        const schemaArg = input.schema;
        let rawSchema = unquoteIdentifier(schemaArg.trim()).trim();
        let didSwap = false;
        if (
          isCodeMode &&
          !isKnownSchema(rawSchema) &&
          schemaPrefix === null &&
          rawSchema !== ""
        ) {
          const triggerAsSchema = schemas.find(
            (s) => s.toLowerCase() === rawUnquotedTrigger.trim().toLowerCase(),
          );
          if (triggerAsSchema !== undefined) {
            const swappedTriggerInput = schemaArg;
            try {
              validateTargetIdentifier(swappedTriggerInput, "Trigger");
            } catch (err: unknown) {
              const truncatedName =
                swappedTriggerInput.length > 50
                  ? swappedTriggerInput.substring(0, 50) + "..."
                  : swappedTriggerInput;
              const reason =
                err instanceof Error ? err.message : "must be a valid identifier";
              return formatHandlerError(
                new ValidationError(
                  `Invalid trigger name '${truncatedName}': ${reason}`,
                ),
              );
            }
            const swappedParsed = parseTableReference(swappedTriggerInput.trim());
            const swappedTargetName =
              isEntirelyQuotedIdentifier(swappedTriggerInput.trim()) ||
              swappedParsed.schema === ""
                ? unquoteIdentifier(swappedTriggerInput.trim())
                : swappedParsed.table;
            const existsInSwapped = await adapter.executeReadQuery(
              buildSchemaQuery(triggerAsSchema),
              [swappedTargetName],
            );
            const existsAsTrigger = await adapter.executeReadQuery(
              buildAllSchemasQuery(),
              Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
            );
            if (
              (existsInSwapped.rows?.length ?? 0) > 0 ||
              (existsAsTrigger.rows?.length ?? 0) === 0
            ) {
              input = {
                ...input,
                name: swappedTriggerInput,
                schema: triggerAsSchema,
              };
              rawUnquotedTrigger = unquoteIdentifier(swappedTriggerInput.trim());
              entirelyQuoted = isEntirelyQuotedIdentifier(swappedTriggerInput.trim());
              parsed = parseTableReference(swappedTriggerInput.trim());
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
              didSwap = true;
            }
          } else {
            const schemaArgIsKnownTrigger =
              isSpatialiteSystemTrigger(rawSchema) ||
              rawSchema.toLowerCase().startsWith("sqlite_") ||
              ((
                await adapter.executeReadQuery(
                  buildAllSchemasQuery(),
                  Array.from({ length: schemas.length }, () => rawSchema),
                )
              ).rows?.length ?? 0) > 0;
            const triggerArgIsKnownTrigger =
              isSpatialiteSystemTrigger(rawUnquotedTrigger) ||
              rawUnquotedTrigger.toLowerCase().startsWith("sqlite_") ||
              ((
                await adapter.executeReadQuery(
                  buildAllSchemasQuery(),
                  Array.from({ length: schemas.length }, () => rawUnquotedTrigger),
                )
              ).rows?.length ?? 0) > 0;
            if (schemaArgIsKnownTrigger && !triggerArgIsKnownTrigger) {
              return formatHandlerError(
                databaseNotFoundError(rawUnquotedTrigger.trim()),
              );
            }
          }
        }
        if (!didSwap) {
          try {
            validateTargetIdentifier(schemaArg, "Schema");
          } catch (err: unknown) {
            const reason =
              err instanceof Error ? err.message : "must be a valid identifier";
            return formatHandlerError(
              new ValidationError(`Invalid schema name '${schemaArg}': ${reason}`),
            );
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

      if (isSpatialiteSystemTrigger(actualTriggerName) || isSpatialiteSystemTrigger(rawUnquotedTrigger)) {
        return formatHandlerError(
          new ValidationError(`Cannot drop system trigger '${input.name}'`, "SYSTEM_TRIGGER_PROTECTED"),
        );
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
        if (resolvedSchema !== null && resolvedSchema !== "") {
          const shadowTablesLower = await collectShadowTablesInSchema(
            adapter,
            resolvedSchema,
          );
          if (shadowTablesLower.has(targetTblName.toLowerCase())) {
            return formatHandlerError(
              new ValidationError(
                `Cannot drop trigger '${input.name}' on virtual-table shadow table '${targetTblName}'`,
                "SHADOW_TABLE_PROTECTED",
                {
                  suggestion:
                    "This trigger belongs to an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid') and cannot be dropped directly.",
                },
              ),
            );
          }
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
