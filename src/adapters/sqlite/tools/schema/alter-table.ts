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
import { validateColumnType, quoteIdentifier, parseTableReference, quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  ConflictError,
  suggestColumnName,
} from "../../../../utils/errors/index.js";
import { isSpatialiteSystemTable } from "./system-filters.js";
import { resolveAliases } from "../../types.js";
import {
  AlterTableSchema,
  AlterTableOutputSchema,
} from "../../schemas/schema.js";
import { validateQuery } from "../../../query-validation.js";
import { rowString } from "../../../../utils/row-accessors.js";

/**
 * Format a default value for SQL.
 * Handles strings, numbers, booleans, NULL, and SQL expressions.
 */
async function formatDefaultValue(value: unknown, adapter: SqliteAdapter): Promise<string> {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (typeof value === "string") {
    // Check if it's a SQL expression (contains function call or keywords)
    const normalized = value.toUpperCase().trim();
    const isSpecialKeyword = /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
    const isSqlExpression =
      normalized === "DATETIME('NOW')" ||
      normalized === "(DATETIME('NOW'))";
    
    if (isSpecialKeyword) {
      return value;
    } else if (isSqlExpression) {
      return normalized.startsWith("(") ? value : `(${value})`;
    } else if (normalized.startsWith("(") && normalized.endsWith(")")) {
      // If it starts and ends with parentheses, assume it's an expression like (strftime('%s','now'))
      try {
         validateQuery(`SELECT 1 WHERE ${value}`, true);
         await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${value}`);
         return value;
      } catch {
         // Fallback to literal string if it doesn't validate as an expression
         return `'${value.replace(/'/g, "''")}'`;
      }
    } else {
      // Literal string value - quote it
      return `'${value.replace(/'/g, "''")}'`;
    }
  } else if (value instanceof Uint8Array) {
    // Buffer is a Uint8Array subclass, so this branch also covers Node Buffers
    let hex: string;
    if (typeof Buffer !== 'undefined') {
      hex = Buffer.from(value).toString("hex").toUpperCase();
    } else {
      hex = Array.from(value)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
    }
    return `X'${hex}'`;
  } else if (value instanceof Date) {
    if (isNaN(value.getTime())) {
      throw new ValidationError(`Invalid Date provided for defaultValue`);
    }
    return `'${value.toISOString()}'`;
  }
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`;
}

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
        input = AlterTableSchema.parse(
          resolveAliases(params, { tableName: "table" }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Validate table name
      let quotedTable: string;
      try {
        quotedTable = quoteIdentifier(input.table);
      } catch (error: unknown) {
        const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name '${truncatedTable}': ${error instanceof Error ? error.message : "invalid identifier"}`,
            ),
          ),
          sql: "",
        };
      }

      const parsed = parseTableReference(input.table);
      const baseTableName = parsed.table;

      // Protect SQLite internal and SpatiaLite system tables
      if (isSpatialiteSystemTable(baseTableName) || baseTableName.toLowerCase().startsWith("sqlite_")) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Cannot alter system table '${input.table}'`,
              "SYSTEM_TABLE_PROTECTED",
            ),
          ),
          sql: "",
        };
      }

      let schemaPrefix = parsed.schema !== undefined ? `${quoteSingleIdentifier(parsed.schema)}.` : "";
      
      let actualTableName = parsed.table;
      let resourceType = "table";
      let resolvedSchema = parsed.schema;
      let found = false;

      const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
      const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
      
      if (parsed.schema !== undefined) {
        const res = await adapter.executeReadQuery(
          `SELECT name, type FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
          [parsed.table],
        );
        if (res.rows && res.rows.length > 0) {
          const row = res.rows[0];
          if (row) {
            actualTableName = rowString(row, "name");
            resourceType = rowString(row, "type");
            found = true;
          }
        }
      } else {
        // SQLite resolution order: temp, main, then attached databases in order
        const searchOrder = dbs.includes("temp") ? ["temp", ...dbs.filter((d) => d !== "temp")] : dbs;
        for (const db of searchOrder) {
          const res = await adapter.executeReadQuery(
            `SELECT name, type FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [parsed.table],
          );
          if (res.rows && res.rows.length > 0) {
            const row = res.rows[0];
            if (row) {
              resolvedSchema = db;
              schemaPrefix = `${quoteSingleIdentifier(db)}.`;
              actualTableName = rowString(row, "name");
              resourceType = rowString(row, "type");
              found = true;
              break;
            }
          }
        }
      }

      if (!found) {
        return {
          ...formatHandlerError(
            new ResourceNotFoundError(
              `Table or view '${input.table}' does not exist`,
              "TABLE_NOT_FOUND",
              {
                suggestion:
                  "Table or view not found. Run sqlite_list_tables or sqlite_list_views to see available resources.",
                resourceType: "table",
                resourceName: input.table,
              },
            ),
          ),
          sql: "",
        };
      }

      quotedTable = resolvedSchema !== undefined ? `"${resolvedSchema.replace(/"/g, '""')}"."${actualTableName.replace(/"/g, '""')}"` : quoteSingleIdentifier(actualTableName);

      if (resourceType === "view") {
        return {
          ...formatHandlerError(
            new ValidationError(
              `ALTER TABLE operations are not supported on views in SQLite. Drop and recreate the view instead.`,
              "SQLITE_LIMITATION",
            ),
          ),
          sql: "",
        };
      }

      let sql = "";
      try {


        switch (input.operation) {
          case "add_column": {
            if (!input.column) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'column' is required for add_column operation",
                  ),
                ),
                sql: "",
              };
            }
            try {
              quoteSingleIdentifier(input.column);
            } catch (error: unknown) {
              const truncatedCol = input.column.length > 50 ? input.column.substring(0, 50) + "..." : input.column;
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Invalid column name '${truncatedCol}': ${error instanceof Error ? error.message : "invalid identifier"}`,
                  ),
                ),
                sql: "",
              };
            }
            if (!input.type) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'type' is required for add_column operation",
                  ),
                ),
                sql: "",
              };
            }

            // Check if column already exists
            const colCheck = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const existingCols = (colCheck.rows ?? []).map(
              (r) => rowString(r, "name"),
            );
            const colStr = input.column;
            if (existingCols.some(c => c.toLowerCase() === colStr.toLowerCase())) {
              return {
                ...formatHandlerError(
                  new ConflictError(
                    `Column '${input.column}' already exists in table '${input.table}'`,
                    "COLUMN_EXISTS",
                  ),
                ),
                sql: "",
              };
            }

            // SQLite restrictions: new columns cannot have PRIMARY KEY or UNIQUE
            if (/\bPRIMARY\s+KEY\b/i.test(input.type)) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "Cannot add a column with PRIMARY KEY constraint via ALTER TABLE. Create a new table instead.",
                    "SQLITE_LIMITATION",
                  ),
                ),
                sql: "",
              };
            }
            if (/\bUNIQUE\b/i.test(input.type)) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "Cannot add a column with UNIQUE constraint via ALTER TABLE. Add the column first, then create a unique index.",
                    "SQLITE_LIMITATION",
                  ),
                ),
                sql: "",
              };
            }

            // NOT NULL without default or with NULL default is not allowed
            if (!input.nullable && (input.defaultValue === undefined || input.defaultValue === null)) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "Cannot add a NOT NULL column without a non-null default value. Provide a valid 'defaultValue' or set 'nullable' to true.",
                    "SQLITE_LIMITATION",
                  ),
                ),
                sql: "",
              };
            }

            let safeType = "";
            try {
              safeType = validateColumnType(input.type);
            } catch (error: unknown) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Invalid type '${input.type}' for column '${input.column}': ${error instanceof Error ? error.message : String(error)}`,
                  ),
                ),
                sql: "",
              };
            }

            const quotedCol = quoteSingleIdentifier(input.column);
            const parts = [
              `ALTER TABLE ${quotedTable} ADD COLUMN ${quotedCol} ${safeType}`,
            ];
            if (!input.nullable) parts.push("NOT NULL");
            if (input.defaultValue !== undefined) {
              const formattedDefault = await formatDefaultValue(input.defaultValue, adapter);
              if (typeof input.defaultValue === "string") {
                const normalized = input.defaultValue.toUpperCase().trim();
                const isSpecialDate = /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)$/.test(normalized);
                
                // SQLite prohibits adding a column with CURRENT_TIMESTAMP, CURRENT_DATE, or CURRENT_TIME
                // as well as any other non-constant expression.
                if (isSpecialDate || (formattedDefault.startsWith("(") && formattedDefault.endsWith(")") && !formattedDefault.startsWith("'"))) {
                  return {
                    ...formatHandlerError(
                      new ValidationError(
                        "Cannot add a column with a non-constant default value expression (including CURRENT_TIMESTAMP) using ALTER TABLE in SQLite.",
                        "SQLITE_LIMITATION",
                      ),
                    ),
                    sql: "",
                  };
                }
                
                if (!isSpecialDate && !formattedDefault.startsWith("(") && normalized.includes("NOW") && !formattedDefault.startsWith("'")) {
                  // If NOW is used unquoted but not as an expression or special date, block it
                  return {
                    ...formatHandlerError(
                      new ValidationError(
                        "Cannot add a column with a non-constant default value expression using ALTER TABLE in SQLite.",
                        "SQLITE_LIMITATION",
                      ),
                    ),
                    sql: "",
                  };
                }
              }
              parts.push(`DEFAULT ${formattedDefault}`);
            }
            sql = parts.join(" ");
            break;
          }

          case "rename_column": {
            if (!input.column) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'column' is required for rename_column operation",
                  ),
                ),
                sql: "",
              };
            }
            if (!input.newName) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'newName' is required for rename_column operation",
                  ),
                ),
                sql: "",
              };
            }
            try {
              quoteSingleIdentifier(input.newName);
            } catch (error: unknown) {
              const truncatedNewName = input.newName.length > 50 ? input.newName.substring(0, 50) + "..." : input.newName;
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Invalid new column name '${truncatedNewName}': ${error instanceof Error ? error.message : "invalid identifier"}`,
                  ),
                ),
                sql: "",
              };
            }

            // Verify source column exists
            const colInfo = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const colNames = (colInfo.rows ?? []).map(
              (r) => rowString(r, "name"),
            );
            const renameColStr = input.column;
            const sourceCol = colNames.find(c => c.toLowerCase() === renameColStr.toLowerCase());
            if (!sourceCol) {
              return {
                ...formatHandlerError(
                  new ResourceNotFoundError(
                    `Column '${renameColStr}' does not exist in table '${input.table}'`,
                    "COLUMN_NOT_FOUND",
                    {
                      suggestion: suggestColumnName(renameColStr, colNames),
                      resourceType: "column",
                      resourceName: renameColStr,
                    },
                  ),
                ),
                sql: "",
              };
            }

            // Check target name doesn't already exist
            const newNameStr = input.newName;
            if (colNames.some(c => c.toLowerCase() === newNameStr.toLowerCase() && c.toLowerCase() !== sourceCol.toLowerCase())) {
              return {
                ...formatHandlerError(
                  new ConflictError(
                    `Column '${newNameStr}' already exists in table '${input.table}'`,
                    "COLUMN_EXISTS",
                  ),
                ),
                sql: "",
              };
            }

            const oldCol = quoteSingleIdentifier(sourceCol);
            const newCol = quoteSingleIdentifier(input.newName);
            sql = `ALTER TABLE ${quotedTable} RENAME COLUMN ${oldCol} TO ${newCol}`;
            break;
          }

          case "drop_column": {
            if (!input.column) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'column' is required for drop_column operation",
                  ),
                ),
                sql: "",
              };
            }

            // Verify column exists
            const dropColInfo = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const dropColNames = (dropColInfo.rows ?? []).map(
              (r) => rowString(r, "name"),
            );
            const dropColStr = input.column;
            const dropColTarget = dropColNames.find(c => c.toLowerCase() === dropColStr.toLowerCase());
            if (!dropColTarget) {
              return {
                ...formatHandlerError(
                  new ResourceNotFoundError(
                    `Column '${dropColStr}' does not exist in table '${input.table}'`,
                    "COLUMN_NOT_FOUND",
                    {
                      suggestion: suggestColumnName(dropColStr, dropColNames),
                      resourceType: "column",
                      resourceName: dropColStr,
                    },
                  ),
                ),
                sql: "",
              };
            }

            // Cannot drop the last column
            if (dropColNames.length <= 1) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "Cannot drop the only column in a table. Drop the table instead.",
                    "SQLITE_LIMITATION",
                  ),
                ),
                sql: "",
              };
            }

            const dropCol = quoteSingleIdentifier(dropColTarget);
            sql = `ALTER TABLE ${quotedTable} DROP COLUMN ${dropCol}`;
            break;
          }

          case "rename_table": {
            if (!input.newName) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "'newName' is required for rename_table operation",
                  ),
                ),
                sql: "",
              };
            }

            // Validate new table name
            try {
              quoteSingleIdentifier(input.newName);
            } catch (error: unknown) {
              const truncatedNewName = input.newName.length > 50 ? input.newName.substring(0, 50) + "..." : input.newName;
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Invalid new table name '${truncatedNewName}': ${error instanceof Error ? error.message : "invalid identifier"}`,
                  ),
                ),
                sql: "",
              };
            }

            const newTableNameStr = input.newName;
            if (isSpatialiteSystemTable(newTableNameStr) || newTableNameStr.toLowerCase().startsWith("sqlite_")) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Cannot rename table to system table name '${newTableNameStr}'`,
                    "SYSTEM_TABLE_PROTECTED",
                  ),
                ),
                sql: "",
              };
            }

            // Check new name doesn't exist
            const newTableCheck = await adapter.executeReadQuery(
              `SELECT name FROM ${schemaPrefix}sqlite_master WHERE name COLLATE NOCASE = ?`,
              [newTableNameStr],
            );
            const foundNames = newTableCheck.rows?.map(r => rowString(r, "name")) ?? [];
            if (foundNames.some(n => n.toLowerCase() === newTableNameStr.toLowerCase() && n.toLowerCase() !== actualTableName.toLowerCase())) {
              return {
                ...formatHandlerError(
                  new ConflictError(
                    `Table '${newTableNameStr}' already exists`,
                    "TABLE_EXISTS",
                  ),
                ),
                sql: "",
              };
            }

            const newTable = quoteSingleIdentifier(newTableNameStr);
            sql = `ALTER TABLE ${quotedTable} RENAME TO ${newTable}`;
            break;
          }
        }

        await adapter.executeQuery(sql);

        // Invalidate schema cache after DDL
        adapter.clearSchemaCache();

        const messages: Record<string, string> = {
          add_column: `Column '${input.column}' added to table '${input.table}'`,
          rename_column: `Column '${input.column}' renamed to '${input.newName}' in table '${input.table}'`,
          drop_column: `Column '${input.column}' dropped from table '${input.table}'`,
          rename_table: `Table or view '${input.table}' renamed to '${input.newName}'`,
        };

        return {
          success: true,
          message: messages[input.operation],
          sql,
        };
      } catch (error: unknown) {
        const formatted = formatHandlerError(error);
        
        let originalMsg = "";
        if (error instanceof Error) {
          originalMsg = error.message;
          if ("cause" in error && error.cause instanceof Error) {
            originalMsg = error.cause.message;
          }
        }

        if (formatted.code === "TABLE_NOT_FOUND" && typeof formatted.details?.['resourceName'] === "string") {
          const missingTable = formatted.details['resourceName'].replace(/^main\./, "");
          if (missingTable.toLowerCase() !== actualTableName.toLowerCase()) {
            formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a reference to missing table '${missingTable}'. Please drop or fix the broken view/trigger.`;
            formatted.code = "SCHEMA_CORRUPTION";
            formatted.suggestion = undefined;
          }
        } else if (/error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.test(originalMsg) || /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.test(formatted.error)) {
          const match = /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.exec(originalMsg) ?? /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.exec(formatted.error);
          if (match) {
            const type = match[1]?.toLowerCase();
            const name = match[2];
            formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a broken ${type} '${name}'. Please drop or fix the broken ${type}.`;
            formatted.code = "SCHEMA_CORRUPTION";
            formatted.suggestion = undefined;
          }
        }
        return { ...formatted, sql: "" };
      }
    },
  };
}
