/**
 * ALTER TABLE Tool
 *
 * Structured ALTER TABLE operations: ADD COLUMN, RENAME COLUMN,
 * DROP COLUMN (SQLite 3.35+), and RENAME TABLE.
 * Provides validation, existence checks, and SQLite-specific constraint awareness.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { validateAddColumnDefinition } from "./column-definition-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  ConflictError,
  suggestColumnName,
} from "../../../../utils/errors/index.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  AlterTableSchema,
  AlterTableOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  formatDefaultValue,
  getTableColumnNames,
  normalizeSingleIdentifier,
  resolveAlterColumnInput,
  resolveAlterTableTarget,
} from "./alter-table-helpers.js";

/**
 * Matches SQLite schema re-validation errors raised during ALTER TABLE, e.g.
 * `error in trigger trg after drop column: no such column: NEW.col` or
 * `error in index "my idx" after drop column: no such column: "col"`.
 * Groups: 1 = object type, 2 = object name, 3 = " after drop column" marker, 4 = reason.
 */
const DEPENDENT_OBJECT_ERROR_RE =
  /error in (trigger|view|index) (.+?)( after drop column)?: (.*)/i;

export function createAlterTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_alter_table",
    description:
      "Alter a table's structure. Supports: add_column (add a new column), rename_column (rename an existing column), drop_column (remove a column, SQLite 3.35+), rename_table (rename the table). Provides validation and SQLite-specific constraint checking.",
    group: "schema",
    inputSchema: AlterTableSchema,
    outputSchema: AlterTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Alter Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = AlterTableSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let sql = "";
      let actualTableName = input.table;
      let droppedColTarget = "";
      try {
        const target = await resolveAlterTableTarget(
          adapter,
          input.table,
          input.schema,
          input.operation,
        );
        actualTableName = target.actualTableName;
        const { resolvedSchema, schemaPrefix, quotedTable, searchOrder } =
          target;

        let message = "";

        switch (input.operation) {
          case "add_column": {
            if (!input.column) {
              throw new ValidationError(
                "'column' is required for add_column operation",
              );
            }
            if (!input.type) {
              throw new ValidationError(
                "'type' is required for add_column operation",
              );
            }

            const existingCols = await getTableColumnNames(
              adapter,
              schemaPrefix,
              actualTableName,
            );
            const colStr = resolveAlterColumnInput(
              input.column,
              actualTableName,
              existingCols,
              resolvedSchema,
            );
            if (
              existingCols.some((c) => c.toLowerCase() === colStr.toLowerCase())
            ) {
              throw new ConflictError(
                `Column '${colStr}' already exists in table '${input.table}'`,
                "COLUMN_EXISTS",
              );
            }

            // Validates the type plus any inline column constraints SQLite allows in
            // ADD COLUMN (NOT NULL, CHECK, COLLATE, REFERENCES, VIRTUAL generated).
            // PRIMARY KEY / UNIQUE / STORED generated columns are SQLITE_LIMITATION errors.
            const safeType = validateAddColumnDefinition(input.type);
            const isGenerated = /\b(?:GENERATED\s+ALWAYS\s+)?AS\s*\(/i.test(
              safeType,
            );

            if (isGenerated && input.defaultValue !== undefined) {
              throw new ValidationError(
                "Cannot specify 'defaultValue' on a generated column in SQLite.",
                "SQLITE_LIMITATION",
              );
            }

            const hasInlineNotNull = /\bNOT\s+NULL\b/i.test(input.type);
            const isNotNull = !input.nullable || hasInlineNotNull;

            // NOT NULL without default or with NULL default is not allowed (except on generated columns)
            const isNullDefault =
              input.defaultValue === undefined ||
              input.defaultValue === null ||
              (typeof input.defaultValue === "string" &&
                input.defaultValue.trim().toUpperCase() === "NULL");
            if (isNotNull && isNullDefault && !isGenerated) {
              throw new ValidationError(
                "Cannot add a NOT NULL column without a non-null default value. Provide a valid 'defaultValue' or set 'nullable' to true.",
                "SQLITE_LIMITATION",
              );
            }

            const quotedCol = quoteSingleIdentifier(colStr);
            const parts = [
              `ALTER TABLE ${quotedTable} ADD COLUMN ${quotedCol} ${safeType}`,
            ];
            if (isNotNull && !hasInlineNotNull) parts.push("NOT NULL");
            if (input.defaultValue !== undefined) {
              const formattedDefault = await formatDefaultValue(
                input.defaultValue,
                adapter,
              );
              if (typeof input.defaultValue === "string") {
                const normalized = input.defaultValue.toUpperCase().trim();
                const isSpecialDate =
                  /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)$/.test(
                    normalized,
                  );

                // SQLite prohibits adding a column with CURRENT_TIMESTAMP, CURRENT_DATE, or CURRENT_TIME
                // as well as any other non-constant expression.
                if (
                  isSpecialDate ||
                  (formattedDefault.startsWith("(") &&
                    formattedDefault.endsWith(")") &&
                    !formattedDefault.startsWith("'"))
                ) {
                  throw new ValidationError(
                    "Cannot add a column with a non-constant default value expression (including CURRENT_TIMESTAMP) using ALTER TABLE in SQLite.",
                    "SQLITE_LIMITATION",
                  );
                }

                if (
                  !isSpecialDate &&
                  !formattedDefault.startsWith("(") &&
                  normalized.includes("NOW") &&
                  !formattedDefault.startsWith("'")
                ) {
                  throw new ValidationError(
                    "Cannot add a column with a non-constant default value expression using ALTER TABLE in SQLite.",
                    "SQLITE_LIMITATION",
                  );
                }
              }
              parts.push(`DEFAULT ${formattedDefault}`);
            }
            sql = parts.join(" ");
            message = `Column '${colStr}' added to table '${input.table}'`;
            break;
          }

          case "rename_column": {
            if (!input.column) {
              throw new ValidationError(
                "'column' is required for rename_column operation",
              );
            }
            if (!input.newName) {
              throw new ValidationError(
                "'newName' is required for rename_column operation",
              );
            }
            const colNames = await getTableColumnNames(
              adapter,
              schemaPrefix,
              actualTableName,
            );
            const renameColStr = resolveAlterColumnInput(
              input.column,
              actualTableName,
              colNames,
              resolvedSchema,
            );
            const newNameStr = resolveAlterColumnInput(
              input.newName,
              actualTableName,
              colNames,
              resolvedSchema,
            );

            const sourceCol = colNames.find(
              (c) => c.toLowerCase() === renameColStr.toLowerCase(),
            );
            if (!sourceCol) {
              throw new ResourceNotFoundError(
                `Column '${renameColStr}' does not exist in table '${input.table}'`,
                "COLUMN_NOT_FOUND",
                {
                  suggestion: suggestColumnName(renameColStr, colNames),
                  resourceType: "column",
                  resourceName: renameColStr,
                },
              );
            }

            // Check target name doesn't already exist (or is identical to current name)
            if (
              sourceCol === newNameStr ||
              colNames.some(
                (c) =>
                  c.toLowerCase() === newNameStr.toLowerCase() &&
                  c.toLowerCase() !== sourceCol.toLowerCase(),
              )
            ) {
              throw new ConflictError(
                `Column '${newNameStr}' already exists in table '${input.table}'`,
                "COLUMN_EXISTS",
              );
            }

            const oldCol = quoteSingleIdentifier(sourceCol);
            const newCol = quoteSingleIdentifier(newNameStr);
            sql = `ALTER TABLE ${quotedTable} RENAME COLUMN ${oldCol} TO ${newCol}`;
            message = `Column '${renameColStr}' renamed to '${newNameStr}' in table '${input.table}'`;
            break;
          }

          case "drop_column": {
            if (!input.column) {
              throw new ValidationError(
                "'column' is required for drop_column operation",
              );
            }
            const dropColNames = await getTableColumnNames(
              adapter,
              schemaPrefix,
              actualTableName,
            );
            const dropColStr = resolveAlterColumnInput(
              input.column,
              actualTableName,
              dropColNames,
              resolvedSchema,
            );

            const matchedDropCol = dropColNames.find(
              (c) => c.toLowerCase() === dropColStr.toLowerCase(),
            );
            if (!matchedDropCol) {
              throw new ResourceNotFoundError(
                `Column '${dropColStr}' does not exist in table '${input.table}'`,
                "COLUMN_NOT_FOUND",
                {
                  suggestion: suggestColumnName(dropColStr, dropColNames),
                  resourceType: "column",
                  resourceName: dropColStr,
                },
              );
            }
            droppedColTarget = matchedDropCol;

            // Cannot drop the last column
            if (dropColNames.length <= 1) {
              throw new ValidationError(
                "Cannot drop the only column in a table. Drop the table instead.",
                "SQLITE_LIMITATION",
              );
            }

            const dropCol = quoteSingleIdentifier(matchedDropCol);
            sql = `ALTER TABLE ${quotedTable} DROP COLUMN ${dropCol}`;
            message = `Column '${dropColStr}' dropped from table '${input.table}'`;
            break;
          }

          case "rename_table": {
            if (!input.newName) {
              throw new ValidationError(
                "'newName' is required for rename_table operation",
              );
            }

            try {
              validateTargetIdentifier(input.newName, "New table");
            } catch (error: unknown) {
              const truncatedNew =
                input.newName.length > 50
                  ? input.newName.substring(0, 50) + "..."
                  : input.newName;
              throw new ValidationError(
                `Invalid new table name '${truncatedNew}': ${error instanceof Error ? error.message : "invalid identifier"}`,
              );
            }

            let rawNewTable = input.newName;
            const entirelyQuotedNew = isEntirelyQuotedIdentifier(
              rawNewTable.trim(),
            );
            const parsedNew = parseTableReference(rawNewTable);
            if (
              !entirelyQuotedNew &&
              parsedNew.schema !== undefined &&
              parsedNew.schema !== ""
            ) {
              if (
                parsedNew.schema.toLowerCase() === resolvedSchema?.toLowerCase()
              ) {
                rawNewTable = parsedNew.table;
              } else if (
                searchOrder.some(
                  (d) => d.toLowerCase() === parsedNew.schema?.toLowerCase(),
                )
              ) {
                throw new ValidationError(
                  `Cannot rename table across schemas ('${resolvedSchema ?? "main"}' to '${parsedNew.schema}') in SQLite.`,
                  "SQLITE_LIMITATION",
                );
              } else {
                // Unquoted `prefix.name` where prefix is not attached: reject instead of
                // silently creating a table literally named "prefix.name".
                throw databaseNotFoundError(
                  parsedNew.schema,
                  dottedNameSuggestion(parsedNew.schema, parsedNew.table),
                );
              }
            }

            const newTableNameStr = normalizeSingleIdentifier(
              rawNewTable,
              "new table name",
            );

            if (
              isSpatialiteSystemTable(newTableNameStr) ||
              newTableNameStr.toLowerCase().startsWith("sqlite_")
            ) {
              throw new ValidationError(
                `Cannot rename table to system table name '${newTableNameStr}'`,
                "SYSTEM_TABLE_PROTECTED",
              );
            }

            // Check new name doesn't exist as a table/view/index (including case-variant of current table)
            const newTableCheck = await adapter.executeReadQuery(
              `SELECT name, type FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'view', 'index') AND name COLLATE NOCASE = ?`,
              [newTableNameStr],
            );
            const conflictRow = newTableCheck.rows?.find(
              (r) =>
                rowString(r, "name").toLowerCase() ===
                newTableNameStr.toLowerCase(),
            );
            if (conflictRow !== undefined) {
              const rawConflictType = rowString(conflictRow, "type");
              const conflictType =
                rawConflictType !== "" ? rawConflictType : "table";
              const conflictLabel =
                conflictType.charAt(0).toUpperCase() + conflictType.slice(1);
              throw new ConflictError(
                `${conflictLabel} '${rowString(conflictRow, "name")}' already exists`,
                "TABLE_EXISTS",
                {
                  suggestion: `Tables, views, and indexes share one namespace in SQLite. Choose a different newName or drop the existing ${conflictType} first.`,
                },
              );
            }

            const newTable = quoteSingleIdentifier(newTableNameStr);
            sql = `ALTER TABLE ${quotedTable} RENAME TO ${newTable}`;
            message = `Table '${input.table}' renamed to '${newTableNameStr}'`;
            break;
          }
        }

        await adapter.executeQuery(sql);

        // Invalidate schema cache after DDL
        adapter.clearSchemaCache();

        return {
          success: true,
          message,
          sql,
        };
      } catch (error: unknown) {
        const formatted = formatHandlerError(error);

        if (sql !== "") {
          let originalMsg = "";
          if (error instanceof Error) {
            originalMsg = error.message;
            if ("cause" in error && error.cause instanceof Error) {
              originalMsg = error.cause.message;
            }
          }

          if (
            formatted.code === "TABLE_NOT_FOUND" &&
            typeof formatted.details?.["resourceName"] === "string"
          ) {
            const missingTable = formatted.details["resourceName"].replace(
              /^main\./,
              "",
            );
            if (missingTable.toLowerCase() !== actualTableName.toLowerCase()) {
              formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a reference to missing table '${missingTable}'. Please drop or fix the broken view/trigger.`;
              formatted.code = "SCHEMA_CORRUPTION";
              formatted.suggestion = undefined;
            }
          } else if (
            DEPENDENT_OBJECT_ERROR_RE.test(originalMsg) ||
            DEPENDENT_OBJECT_ERROR_RE.test(formatted.error)
          ) {
            const match =
              DEPENDENT_OBJECT_ERROR_RE.exec(originalMsg) ??
              DEPENDENT_OBJECT_ERROR_RE.exec(formatted.error);
            if (match) {
              const type = match[1]?.toLowerCase();
              const name = match[2];
              const isAfterDrop = match[3] !== undefined;
              const reason = match[4] ?? "";
              const rawColRef =
                /no such column:\s*(.+?)(?:\s+-\s+should this be\b|$)/i
                  .exec(reason)?.[1]
                  ?.trim();
              let missingCol: string | undefined;
              if (rawColRef !== undefined) {
                let cur = rawColRef;
                while (!isEntirelyQuotedIdentifier(cur)) {
                  const parsedCol = parseTableReference(cur);
                  if (parsedCol.schema === undefined) break;
                  cur = parsedCol.table.trim();
                }
                missingCol = unquoteIdentifier(cur);
              }
              if (
                isAfterDrop &&
                droppedColTarget !== "" &&
                missingCol?.toLowerCase() === droppedColTarget.toLowerCase()
              ) {
                formatted.error = `Cannot drop column '${droppedColTarget}' because ${type} '${name}' depends on it. Drop or update the ${type} first.`;
                formatted.code = "DROP_COLUMN_FAILED";
                formatted.suggestion = `Drop or recreate the dependent ${type} '${name}' before dropping column '${droppedColTarget}'.`;
              } else if (type !== "index") {
                formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a broken ${type} '${name}'. Please drop or fix the broken ${type}.`;
                formatted.code = "SCHEMA_CORRUPTION";
                formatted.suggestion = undefined;
              }
            }
          }
        }
        return { ...formatted, sql: "" };
      }
    },
  };
}
