/**
 * Column Validation Utilities
 *
 * Shared functions for validating table and column existence.
 * Used by geo, text, and stats tool groups to prevent silent
 * failures when SQLite treats quoted nonexistent identifiers
 * as string literals.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../utils/errors/index.js";

/**
 * Validate that a table (or view) exists.
 * Throws TABLE_NOT_FOUND if not found in sqlite_master.
 */
export async function validateTableExists(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<void> {
  let schema: string | null = null;
  let table = tableName;

  const parts = tableName.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    schema = parts[0];
    table = parts[1];
  } else if (parts.length > 2) {
    throw new ResourceNotFoundError(
      `Invalid table identifier: '${tableName}'`,
      "TABLE_NOT_FOUND",
      {
        suggestion: "Use 'table' or 'schema.table' format.",
        resourceType: "table",
        resourceName: tableName,
      },
    );
  }

  let pragmaQuery = "SELECT 1 FROM pragma_table_list(?) WHERE type IN ('table', 'view', 'virtual', 'shadow')";
  const params: unknown[] = [table];

  if (schema) {
    pragmaQuery += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }
  pragmaQuery += " LIMIT 1";

  const tableCheck = await adapter.executeReadQuery(pragmaQuery, params);

  if (!tableCheck.rows || tableCheck.rows.length === 0) {
    throw new ResourceNotFoundError(
      `Table '${tableName}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Table not found. Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: tableName,
      },
    );
  }
}

/**
 * Validate that a column exists in a table.
 * Prevents silent success when SQLite treats quoted nonexistent identifiers as string literals.
 */
export async function validateColumnExists(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<void> {
  // First check if the table exists
  await validateTableExists(adapter, tableName);

  let schema: string | null = null;
  let table = tableName;
  const parts = tableName.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    schema = parts[0];
    table = parts[1];
  }

  let colNameToCheck = columnName;
  const colParts = columnName.split(".");
  if (colParts.length > 1) {
    colNameToCheck = colParts[colParts.length - 1] ?? "";
    if (!colNameToCheck) {
      throw new ResourceNotFoundError(
        `Invalid column identifier: '${columnName}'`,
        "COLUMN_NOT_FOUND",
        {
          suggestion: "Use 'column' or 'table.column' format.",
          resourceType: "column",
          resourceName: columnName,
        },
      );
    }
  }

  let pragmaQuery = "SELECT name FROM pragma_table_info(?) WHERE LOWER(name) = LOWER(?) LIMIT 1";
  const params: unknown[] = [table, colNameToCheck];
  if (schema) {
    pragmaQuery = "SELECT name FROM pragma_table_info(?, ?) WHERE LOWER(name) = LOWER(?) LIMIT 1";
    params.length = 0;
    params.push(table, schema, colNameToCheck);
  }

  const result = await adapter.executeReadQuery(pragmaQuery, params);
  if (!result.rows || result.rows.length === 0) {
    throw new ResourceNotFoundError(
      `Column '${colNameToCheck}' not found in table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: colNameToCheck,
      },
    );
  }
}

/**
 * Validate that multiple columns exist in a table.
 * Optimized: validates table once, fetches all columns in a single
 * pragma_table_info query, then checks membership in-memory.
 */
export async function validateColumnsExist(
  adapter: SqliteAdapter,
  tableName: string,
  columnNames: string[],
): Promise<void> {
  // Validate table existence once
  await validateTableExists(adapter, tableName);

  let schema: string | null = null;
  let table = tableName;
  const parts = tableName.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    schema = parts[0];
    table = parts[1];
  }

  let pragmaQuery = "SELECT name FROM pragma_table_info(?)";
  const params: unknown[] = [table];
  if (schema) {
    pragmaQuery = "SELECT name FROM pragma_table_info(?, ?)";
    params.length = 0;
    params.push(table, schema);
  }

  const pragmaResult = await adapter.executeReadQuery(pragmaQuery, params);
  const existingColumns = new Set<string>();
  for (const row of pragmaResult.rows ?? []) {
    if (typeof row["name"] === "string") {
      existingColumns.add(row["name"].toLowerCase());
    }
  }

  for (const col of columnNames) {
    let colNameToCheck = col;
    const colParts = col.split(".");
    if (colParts.length > 1) {
      colNameToCheck = colParts[colParts.length - 1] ?? "";
      if (!colNameToCheck) {
        throw new ResourceNotFoundError(
          `Invalid column identifier: '${col}'`,
          "COLUMN_NOT_FOUND",
          {
            suggestion: "Use 'column' or 'table.column' format.",
            resourceType: "column",
            resourceName: col,
          },
        );
      }
    }

    if (!existingColumns.has(colNameToCheck.toLowerCase())) {
      throw new ResourceNotFoundError(
        `Column '${colNameToCheck}' not found in table '${tableName}'`,
        "COLUMN_NOT_FOUND",
        {
          suggestion:
            "Column not found. Use sqlite_describe_table to see available columns.",
          resourceType: "column",
          resourceName: colNameToCheck,
        },
      );
    }
  }
}
