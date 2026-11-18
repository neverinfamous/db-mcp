import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  DbMcpError,
  ValidationError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import type { z } from "zod";
import {
  DisableVersioningCodeModeValidationSchema,
  DisableVersioningSchema,
  DisableVersioningValidationSchema,
  DisableVersioningOutputSchema,
  type DisableVersioningDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import { preprocessVersioningParams } from "./versioning-helpers.js";

/**
 * Disable Optimistic Concurrency Control on a table.
 */
export function createDisableVersioningTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_disable_versioning",
    description:
      "Disable optimistic concurrency control (OCC) on a table. Drops the _version column and its trigger.",
    group: "core",
    inputSchema: DisableVersioningSchema,
    outputSchema: DisableVersioningOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Disable Versioning"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: z.infer<typeof DisableVersioningDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/scalar-boolean heuristics
        // behind context.isCodeMode === true so Direct MCP validates literal inputs deterministically.
        const candidateParams = isCodeMode
          ? await preprocessVersioningParams(adapter, params, true, true)
          : params;
        input = isCodeMode
          ? DisableVersioningCodeModeValidationSchema.parse(candidateParams)
          : DisableVersioningValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      try {
        const validationError = await validateConvenienceTableExists(
          adapter,
          input.table,
          isCodeMode,
        );
        if (validationError) {
          if (input.ifExists && validationError.code === "TABLE_NOT_FOUND") {
            return {
              success: true,
              message: `Table '${input.table}' does not exist (no changes made).`,
              sql: "",
            };
          }
          return { ...validationError, sql: "" };
        }

        const { safeTable, schema, table } =
          await resolveConvenienceTableTarget(adapter, input.table, isCodeMode);

        if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
          return {
            ...formatHandlerError(
              new ConfigurationError(
                `Cannot disable versioning on a system table ('${input.table}'). Versioning is only supported on standard tables.`,
              ),
            ),
            sql: "",
          };
        }

        const safeSchema = quoteSingleIdentifier(schema);
        let rawTriggerName = `_mcp_version_${table.replace(/\./g, "_")}`;

        const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
        const pragmaListParams = [table, schema];
        const tableCheck = await adapter.executeReadQuery(
          pragmaListQuery,
          pragmaListParams,
        );

        if (tableCheck.rows && tableCheck.rows.length > 0) {
          const tableType = tableCheck.rows[0]?.["type"];
          if (
            tableType === "view" ||
            tableType === "virtual" ||
            tableType === "shadow"
          ) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Cannot disable versioning on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`,
                ),
              ),
              sql: "",
            };
          }
        }

        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [table, schema],
        );
        const versionCol = (pragmaCheck.rows ?? []).find(
          (col: Record<string, unknown>) =>
            String(col["name"]).toLowerCase() === "_version",
        );
        const hasVersionColumn = versionCol !== undefined;

        if (versionCol !== undefined) {
          const hiddenFlag = Number(versionCol["hidden"]);
          if (hiddenFlag === 2 || hiddenFlag === 3) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
                ),
              ),
              sql: "",
            };
          }
          if (Number(versionCol["pk"]) > 0) {
            return {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
                ),
              ),
              sql: "",
            };
          }
        }

        if (!hasVersionColumn && !input.ifExists) {
          return {
            ...formatHandlerError(
              new ConfigurationError(
                `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
              ),
            ),
            sql: "",
          };
        }

        // Inspect existing triggers in the target schema to avoid dropping another table's trigger
        // (e.g. "dot.tbl" vs "dot_tbl") and to save trigger SQL for rollback if DROP COLUMN fails.
        const savedTriggerSqls: string[] = [];
        const triggerNamesToDrop: string[] = [];
        const tableTrigCheck = await adapter.executeReadQuery(
          `SELECT name, sql FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(tbl_name) = LOWER(?) AND LOWER(name) LIKE '_mcp_version_%'`,
          [table],
        );
        const tableTrigRows = tableTrigCheck.rows ?? [];
        if (tableTrigRows.length > 0) {
          for (const row of tableTrigRows) {
            if (typeof row["name"] === "string") {
              triggerNamesToDrop.push(row["name"]);
            }
            if (typeof row["sql"] === "string" && row["sql"] !== "") {
              savedTriggerSqls.push(row["sql"]);
            }
          }
          if (triggerNamesToDrop[0] !== undefined) {
            rawTriggerName = triggerNamesToDrop[0];
          }
        } else {
          const nameTrigCheck = await adapter.executeReadQuery(
            `SELECT tbl_name FROM ${safeSchema}.sqlite_schema WHERE type = 'trigger' AND LOWER(name) = LOWER(?) LIMIT 1`,
            [rawTriggerName],
          );
          const nameTrigOwner = nameTrigCheck.rows?.[0]?.["tbl_name"];
          if (
            typeof nameTrigOwner !== "string" ||
            nameTrigOwner.toLowerCase() === table.toLowerCase()
          ) {
            triggerNamesToDrop.push(rawTriggerName);
          }
        }

        const triggerName = quoteSingleIdentifier(rawTriggerName);
        const isSchemaQualified =
          safeTable === `${safeSchema}.${quoteSingleIdentifier(table)}`;
        const safeTriggerName = isSchemaQualified
          ? `${safeSchema}.${triggerName}`
          : triggerName;

        for (const trig of triggerNamesToDrop) {
          const quotedTrig = quoteSingleIdentifier(trig);
          await adapter.executeWriteQuery(
            `DROP TRIGGER IF EXISTS ${safeSchema}.${quotedTrig};`,
          );
        }

        const rawVersionColName =
          versionCol !== undefined ? String(versionCol["name"]) : "_version";
        const dropVersionColRef =
          rawVersionColName === "_version"
            ? "_version"
            : quoteSingleIdentifier(rawVersionColName);

        if (hasVersionColumn) {
          try {
            await adapter.executeWriteQuery(
              `ALTER TABLE ${safeTable} DROP COLUMN ${dropVersionColRef};`,
            );
          } catch (dropError: unknown) {
            for (const savedTriggerSql of savedTriggerSqls) {
              try {
                const qualifiedTriggerSql = savedTriggerSql.replace(
                  /^(\s*CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?)/i,
                  (prefix: string) =>
                    savedTriggerSql
                      .slice(prefix.length)
                      .startsWith(`${safeSchema}.`)
                      ? prefix
                      : `${prefix}${safeSchema}.`,
                );
                await adapter.executeWriteQuery(qualifiedTriggerSql);
              } catch {
                // Ignore restoration error
              }
            }
            if (
              dropError instanceof DbMcpError &&
              dropError.code === "COLUMN_NOT_FOUND" &&
              dropError.cause instanceof Error &&
              /error in (?:index|trigger|view|table)\b/i.test(
                dropError.cause.message,
              )
            ) {
              throw new ValidationError(
                `Write query failed: ${dropError.cause.message}`,
                "DROP_COLUMN_FAILED",
                {
                  suggestion:
                    "Cannot drop a column that is referenced by an index, CHECK constraint, foreign key, view, or trigger. Drop those dependent objects first.",
                  details: dropError.details,
                  cause: dropError.cause,
                },
              );
            }
            throw dropError;
          }
        }
        adapter.clearSchemaCache();

        const sql = hasVersionColumn
          ? `DROP TRIGGER IF EXISTS ${safeTriggerName};\nALTER TABLE ${safeTable} DROP COLUMN ${dropVersionColRef};`
          : `DROP TRIGGER IF EXISTS ${safeTriggerName};`;

        return {
          success: true,
          message: hasVersionColumn
            ? `Versioning disabled on '${input.table}'. Dropped _version column and trigger.`
            : `Versioning already disabled on '${input.table}', trigger dropped if existed.`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
    },
  };
}
