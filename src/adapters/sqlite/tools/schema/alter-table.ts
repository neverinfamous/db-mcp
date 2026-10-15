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
  validateColumnType,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
  ConflictError,
  suggestColumnName,
} from "../../../../utils/errors/index.js";
import {
  isSpatialiteSystemTable,
  validateTargetIdentifier,
} from "./system-filters.js";
import { resolveAliases } from "../../types.js";
import {
  AlterTableSchema,
  AlterTableOutputSchema,
} from "../../schemas/schema.js";
import { validateQuery } from "../../../query-validation.js";
import { rowString } from "../../../../utils/row-accessors.js";

/**
 * Unquote and validate a single identifier (column or target table name).
 */
function normalizeSingleIdentifier(raw: string, label: string): string {
  const unquoted = unquoteIdentifier(raw);
  if (unquoted.trim() === "") {
    throw new ValidationError(
      `Invalid ${label} '${raw}': ${label} cannot be empty or whitespace`,
    );
  }
  try {
    quoteSingleIdentifier(unquoted);
  } catch (error: unknown) {
    const truncated = raw.length > 50 ? raw.substring(0, 50) + "..." : raw;
    throw new ValidationError(
      `Invalid ${label} '${truncated}': ${error instanceof Error ? error.message : "invalid identifier"}`,
    );
  }
  return unquoted;
}

/**
 * Format a default value for SQL.
 * Handles strings, numbers, booleans, NULL, and SQL expressions.
 */
async function formatDefaultValue(
  value: unknown,
  adapter: SqliteAdapter,
): Promise<string> {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError(
        "Invalid defaultValue: numeric default value must be a finite number",
      );
    }
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    // Check if it's a SQL expression (contains function call or keywords)
    const normalized = value.toUpperCase().trim();
    const isSpecialKeyword =
      /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);
    const isSqlExpression =
      normalized === "DATETIME('NOW')" || normalized === "(DATETIME('NOW'))";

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
    if (typeof Buffer !== "undefined") {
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
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            op: "operation",
            action: "operation",
            columnName: "column",
            col: "column",
            newColumn: "newName",
            newColumnName: "newName",
            newTable: "newName",
            newTableName: "newName",
            to: "newName",
            dataType: "type",
            columnType: "type",
            default: "defaultValue",
          }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      let sql = "";
      let actualTableName = input.table;
      try {
        // Validate table name
        try {
          validateTargetIdentifier(input.table, "Table");
        } catch (error: unknown) {
          const truncatedTable =
            input.table.length > 50
              ? input.table.substring(0, 50) + "..."
              : input.table;
          throw new ValidationError(
            `Invalid table name '${truncatedTable}': ${error instanceof Error ? error.message : "invalid identifier"}`,
          );
        }

        const parsed = parseTableReference(input.table);
        const explicitSchema =
          parsed.schema !== undefined && parsed.schema !== ""
            ? parsed.schema
            : undefined;
        const baseTableName =
          parsed.schema === "" ? unquoteIdentifier(input.table) : parsed.table;
        actualTableName = baseTableName;

        // Protect SQLite internal and SpatiaLite system tables
        if (
          isSpatialiteSystemTable(baseTableName) ||
          baseTableName.toLowerCase().startsWith("sqlite_")
        ) {
          throw new ValidationError(
            `Cannot alter system table '${input.table}'`,
            "SYSTEM_TABLE_PROTECTED",
          );
        }

        let resourceType = "table";
        let tableSql = "";
        let resolvedSchema: string | undefined;
        let schemaPrefix = "";
        let found = false;

        const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
        const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
        const searchOrder = dbs.includes("temp")
          ? ["temp", ...dbs.filter((d) => d !== "temp")]
          : ["temp", ...dbs];

        const matchedDb =
          explicitSchema !== undefined
            ? searchOrder.find(
                (d) => d.toLowerCase() === explicitSchema.toLowerCase(),
              )
            : undefined;

        if (explicitSchema !== undefined && matchedDb !== undefined) {
          const res = await adapter.executeReadQuery(
            `SELECT name, type, sql FROM ${quoteSingleIdentifier(matchedDb)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [baseTableName],
          );
          if (res.rows && res.rows.length > 0) {
            const row = res.rows[0];
            if (row) {
              resolvedSchema = matchedDb;
              schemaPrefix = `${quoteSingleIdentifier(matchedDb)}.`;
              actualTableName = rowString(row, "name");
              resourceType = rowString(row, "type");
              tableSql = rowString(row, "sql");
              found = true;
            }
          }
        }

        if (!found) {
          const candidateNames =
            explicitSchema !== undefined
              ? [unquoteIdentifier(input.table)]
              : [baseTableName];
          for (const candidate of candidateNames) {
            for (const db of searchOrder) {
              try {
                const res = await adapter.executeReadQuery(
                  `SELECT name, type, sql FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
                  [candidate],
                );
                if (res.rows && res.rows.length > 0) {
                  const row = res.rows[0];
                  if (row) {
                    resolvedSchema = db;
                    schemaPrefix = `${quoteSingleIdentifier(db)}.`;
                    actualTableName = rowString(row, "name");
                    resourceType = rowString(row, "type");
                    tableSql = rowString(row, "sql");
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
            `Table or view '${input.table}' does not exist`,
            "TABLE_NOT_FOUND",
            {
              suggestion:
                "Table or view not found. Run sqlite_list_tables or sqlite_list_views to see available resources.",
              resourceType: "table",
              resourceName: input.table,
            },
          );
        }

        if (
          isSpatialiteSystemTable(actualTableName) ||
          actualTableName.toLowerCase().startsWith("sqlite_")
        ) {
          throw new ValidationError(
            `Cannot alter system table '${input.table}'`,
            "SYSTEM_TABLE_PROTECTED",
          );
        }

        if (resourceType === "view") {
          throw new ValidationError(
            `ALTER TABLE operations are not supported on views in SQLite. Drop and recreate the view instead.`,
            "SQLITE_LIMITATION",
          );
        }

        // Check for virtual or shadow tables
        let isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(tableSql);
        let isShadow = false;
        try {
          const tlRes = await adapter.executeReadQuery(
            "SELECT type FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [actualTableName, resolvedSchema ?? "main"],
          );
          const tlType = rowString(tlRes.rows?.[0], "type").toLowerCase();
          if (tlType === "virtual") isVirtual = true;
          if (tlType === "shadow") isShadow = true;
        } catch {
          // Fallback if pragma_table_list is unavailable
        }

        if (isShadow) {
          throw new ValidationError(
            `Cannot alter virtual table shadow table '${input.table}' in SQLite.`,
            "SQLITE_LIMITATION",
          );
        }
        if (isVirtual && input.operation !== "rename_table") {
          throw new ValidationError(
            `ALTER TABLE ${input.operation} is not supported on virtual table '${input.table}' in SQLite.`,
            "SQLITE_LIMITATION",
          );
        }

        const quotedTable =
          resolvedSchema !== undefined
            ? `"${resolvedSchema.replace(/"/g, '""')}"."${actualTableName.replace(/"/g, '""')}"`
            : quoteSingleIdentifier(actualTableName);

        let message = "";

        switch (input.operation) {
          case "add_column": {
            if (!input.column) {
              throw new ValidationError(
                "'column' is required for add_column operation",
              );
            }
            const colStr = normalizeSingleIdentifier(
              input.column,
              "column name",
            );
            if (!input.type) {
              throw new ValidationError(
                "'type' is required for add_column operation",
              );
            }

            // Check if column already exists
            const colCheck = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const existingCols = (colCheck.rows ?? []).map((r) =>
              rowString(r, "name"),
            );
            if (
              existingCols.some((c) => c.toLowerCase() === colStr.toLowerCase())
            ) {
              throw new ConflictError(
                `Column '${colStr}' already exists in table '${input.table}'`,
                "COLUMN_EXISTS",
              );
            }

            // SQLite restrictions: new columns cannot have PRIMARY KEY or UNIQUE
            if (/\bPRIMARY\s+KEY\b/i.test(input.type)) {
              throw new ValidationError(
                "Cannot add a column with PRIMARY KEY constraint via ALTER TABLE. Create a new table instead.",
                "SQLITE_LIMITATION",
              );
            }
            if (/\bUNIQUE\b/i.test(input.type)) {
              throw new ValidationError(
                "Cannot add a column with UNIQUE constraint via ALTER TABLE. Add the column first, then create a unique index.",
                "SQLITE_LIMITATION",
              );
            }

            // NOT NULL without default or with NULL default is not allowed
            const isNullDefault =
              input.defaultValue === undefined ||
              input.defaultValue === null ||
              (typeof input.defaultValue === "string" &&
                input.defaultValue.trim().toUpperCase() === "NULL");
            if (!input.nullable && isNullDefault) {
              throw new ValidationError(
                "Cannot add a NOT NULL column without a non-null default value. Provide a valid 'defaultValue' or set 'nullable' to true.",
                "SQLITE_LIMITATION",
              );
            }

            let safeType = "";
            try {
              safeType = validateColumnType(input.type);
            } catch (error: unknown) {
              throw new ValidationError(
                `Invalid type '${input.type}' for column '${colStr}': ${error instanceof Error ? error.message : String(error)}`,
              );
            }

            const quotedCol = quoteSingleIdentifier(colStr);
            const parts = [
              `ALTER TABLE ${quotedTable} ADD COLUMN ${quotedCol} ${safeType}`,
            ];
            if (!input.nullable) parts.push("NOT NULL");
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
            const renameColStr = normalizeSingleIdentifier(
              input.column,
              "column name",
            );
            const newNameStr = normalizeSingleIdentifier(
              input.newName,
              "new column name",
            );

            // Verify source column exists
            const colInfo = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const colNames = (colInfo.rows ?? []).map((r) =>
              rowString(r, "name"),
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
            const dropColStr = normalizeSingleIdentifier(
              input.column,
              "column name",
            );

            // Verify column exists
            const dropColInfo = await adapter.executeReadQuery(
              `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(actualTableName)})`,
            );
            const dropColNames = (dropColInfo.rows ?? []).map((r) =>
              rowString(r, "name"),
            );
            const dropColTarget = dropColNames.find(
              (c) => c.toLowerCase() === dropColStr.toLowerCase(),
            );
            if (!dropColTarget) {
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

            // Cannot drop the last column
            if (dropColNames.length <= 1) {
              throw new ValidationError(
                "Cannot drop the only column in a table. Drop the table instead.",
                "SQLITE_LIMITATION",
              );
            }

            const dropCol = quoteSingleIdentifier(dropColTarget);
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

            let rawNewTable = input.newName;
            const parsedNew = parseTableReference(rawNewTable);
            if (
              parsedNew.schema !== undefined &&
              parsedNew.schema !== "" &&
              parsedNew.schema.toLowerCase() === resolvedSchema?.toLowerCase()
            ) {
              rawNewTable = parsedNew.table;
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

            // Check new name doesn't exist (including same/case-variant name of current table)
            const newTableCheck = await adapter.executeReadQuery(
              `SELECT name FROM ${schemaPrefix}sqlite_master WHERE name COLLATE NOCASE = ?`,
              [newTableNameStr],
            );
            const foundNames =
              newTableCheck.rows?.map((r) => rowString(r, "name")) ?? [];
            if (
              foundNames.some(
                (n) => n.toLowerCase() === newTableNameStr.toLowerCase(),
              )
            ) {
              throw new ConflictError(
                `Table '${newTableNameStr}' already exists`,
                "TABLE_EXISTS",
              );
            }

            const newTable = quoteSingleIdentifier(newTableNameStr);
            sql = `ALTER TABLE ${quotedTable} RENAME TO ${newTable}`;
            message = `Table or view '${input.table}' renamed to '${newTableNameStr}'`;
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
            /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.test(
              originalMsg,
            ) ||
            /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.test(
              formatted.error,
            )
          ) {
            const match =
              /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.exec(
                originalMsg,
              ) ??
              /error in (trigger|view) ([\w_]+)(?: after drop column)?: (.*)/i.exec(
                formatted.error,
              );
            if (match) {
              const type = match[1]?.toLowerCase();
              const name = match[2];
              formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a broken ${type} '${name}'. Please drop or fix the broken ${type}.`;
              formatted.code = "SCHEMA_CORRUPTION";
              formatted.suggestion = undefined;
            }
          }
        }
        return { ...formatted, sql: "" };
      }
    },
  };
}
