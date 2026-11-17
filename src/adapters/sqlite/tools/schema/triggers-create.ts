/**
 * Create Trigger Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  resolveScopedTableRef,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateColumnsExist } from "../column-validation.js";
import { validateTriggerPseudoRowReferences } from "./trigger-reference-validation.js";
import {
  CreateTriggerSchema,
  CreateTriggerValidationSchema,
  CreateTriggerCodeModeValidationSchema,
  CreateTriggerOutputSchema,
  splitTopLevelCommaColumns,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  validateTriggerWhenClause,
  validateTriggerBody,
  resolveTriggerNameAndSchema,
  validateTriggerTargetType,
  resolveCreateTriggerExplicitSchema,
} from "./triggers-helpers.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? CreateTriggerCodeModeValidationSchema.parse(params)
          : CreateTriggerValidationSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let explicitSchema: string | undefined;
      try {
        const schemaResolved = await resolveCreateTriggerExplicitSchema(
          adapter,
          input,
          isCodeMode,
        );
        input = schemaResolved.input;
        explicitSchema = schemaResolved.explicitSchema;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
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

      let actualTriggerName: string;
      let triggerSchema: string | undefined;
      let rawUnquotedTrigger: string;
      let unquotedTriggeredCandidate: string | undefined;
      try {
        const resolvedTrigger = await resolveTriggerNameAndSchema(
          adapter,
          input.name,
          input.temporary ? undefined : explicitSchema,
          input.ifNotExists,
        );
        actualTriggerName = resolvedTrigger.actualTriggerName;
        triggerSchema = resolvedTrigger.triggerSchema;
        rawUnquotedTrigger = resolvedTrigger.rawUnquotedTrigger;
        unquotedTriggeredCandidate = resolvedTrigger.unquotedTriggeredCandidate;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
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
      const trimmedTableInput = input.table.trim();
      let quotedTable: string;
      try {
        validateTargetIdentifier(input.table, "Table");
        quotedTable = quoteIdentifier(trimmedTableInput);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
        return { ...formatHandlerError(new ValidationError(`Invalid table name '${truncatedTable}': ${msg}`)), sql: "" };
      }

      const parsedTable = parseTableReference(trimmedTableInput);
      const targetSchemaCandidate = triggerSchema ?? explicitSchema;
      const explicitTargetSchema =
        targetSchemaCandidate !== undefined &&
        targetSchemaCandidate.toLowerCase() !== "temp"
          ? targetSchemaCandidate
          : undefined;

      // Verify table exists (resolving literal dotted tables in explicitTargetSchema before reporting schema mismatch)
      let resolvedTable: { schema: string; table: string; tableRefToValidate: string };
      try {
        resolvedTable = await resolveScopedTableRef(adapter, input.table, explicitTargetSchema, isCodeMode);
      } catch (error: unknown) {
        if (explicitTargetSchema !== undefined && error instanceof ResourceNotFoundError && error.code === "TABLE_NOT_FOUND") {
          try {
            const elsewhere = await resolveScopedTableRef(adapter, input.table, undefined, isCodeMode);
            if (elsewhere.schema.toLowerCase() !== explicitTargetSchema.toLowerCase()) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Schema mismatch: trigger schema '${explicitTargetSchema}' does not match table schema '${elsewhere.schema}' (table '${input.table}' only exists in '${elsewhere.schema}')`,
                    "VALIDATION_ERROR",
                    { suggestion: `Qualify the trigger name with '${elsewhere.schema}.' or omit the schema prefix; a trigger must live in the same schema as its table.` },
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
          ...formatHandlerError(new ValidationError(`Schema mismatch: trigger schema '${triggerSchema}' does not match table schema '${resolvedTable.schema}'`)),
          sql: "",
        };
      }

      const actualTableName = resolvedTable.table;
      if (actualTableName.toLowerCase().startsWith("sqlite_") || isSpatialiteSystemTable(actualTableName)) {
        return {
          ...formatHandlerError(new ValidationError(`Cannot create trigger on system table '${input.table}'`, "SYSTEM_TABLE_PROTECTED")),
          sql: "",
        };
      }

      const targetTableSchema =
        resolvedTable.schema !== "" ? resolvedTable.schema : "main";
      const shadowTablesLower = await collectShadowTablesInSchema(
        adapter,
        targetTableSchema,
      );
      if (shadowTablesLower.has(actualTableName.toLowerCase())) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot create trigger on virtual-table shadow table '${input.table}'`,
              "SHADOW_TABLE_PROTECTED",
              {
                suggestion:
                  "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Create triggers on regular base tables or views instead.",
              },
            ),
          ),
          sql: "",
        };
      }

      const entirelyQuotedTable = isEntirelyQuotedIdentifier(trimmedTableInput);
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
      } else if (
        input.temporary &&
        schemaPrefix === null &&
        explicitSchema !== undefined &&
        explicitSchema.toLowerCase() !== "temp"
      ) {
        quotedTable = `${quoteSingleIdentifier(resolvedTable.schema)}.${quoteSingleIdentifier(actualTableName)}`;
      }

      let targetType: string;
      let isWithoutRowid: boolean;
      try {
        const targetInfo = await validateTriggerTargetType(
          adapter,
          actualTableName,
          resolvedTable.schema || schemaPrefix,
          input.timing,
        );
        targetType = targetInfo.targetType;
        isWithoutRowid = targetInfo.isWithoutRowid;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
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
          let validated: string[];
          try {
            validated = await validateColumnsExist(adapter, tableRefToValidate, input.columns);
          } catch (colErr: unknown) {
            if (
              isCodeMode &&
              colErr instanceof ResourceNotFoundError &&
              input.columns.some((c) => c.includes(","))
            ) {
              const splitCols = input.columns
                .flatMap((c) =>
                  c.includes(",") ? splitTopLevelCommaColumns(c.trim()) : [c],
                )
                .filter((c) => c !== "");
              validated = await validateColumnsExist(
                adapter,
                tableRefToValidate,
                splitCols,
              );
            } else {
              throw colErr;
            }
          }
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

      // Normalize and validate optional WHEN clause and trigger body
      let normalizedWhenClause: string | undefined;
      let body: string;
      let lastSignificantChar: string;
      try {
        normalizedWhenClause = validateTriggerWhenClause(input.whenClause);
        const validatedBody = validateTriggerBody(input.body);
        body = validatedBody.body;
        lastSignificantChar = validatedBody.lastSignificantChar;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Reject NEW/OLD references SQLite would only fail on at fire time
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

        if (resolvedColumns.length > 0) {
          const quotedCols = resolvedColumns.map((col) => quoteSingleIdentifier(col));
          parts.push(`${input.event} OF ${quotedCols.join(", ")}`);
        } else {
          parts.push(input.event);
        }

        parts.push("ON", quotedTable);
        if (input.forEachRow) parts.push("FOR EACH ROW");
        if (normalizedWhenClause !== undefined) parts.push(`WHEN ${normalizedWhenClause}`);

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
