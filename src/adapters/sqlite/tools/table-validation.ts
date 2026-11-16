/**
 * Table Validation Utilities
 *
 * Shared functions for validating identifier syntax and table existence.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";

/**
 * Validate that a raw table or column reference does not contain null bytes,
 * empty quoted identifiers, or incomplete schema.table dot syntax.
 * Throws InvalidIdentifierError (mapped to VALIDATION_ERROR) if malformed.
 */
export function validateIdentifierReference(ref: string): void {
  const trimmed = ref.trim();
  const isQuoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!isQuoted && /^\.+$/.test(trimmed)) {
    quoteSingleIdentifier("");
  }
  const rawUnquoted = unquoteIdentifier(trimmed);
  if (rawUnquoted.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(trimmed);
  if (parsed.schema !== undefined) {
    if (
      parsed.table.trim() === "" ||
      (!isQuoted && /^\.+$/.test(parsed.table.trim()))
    ) {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema === "" && !trimmed.startsWith(".")) {
      quoteSingleIdentifier("");
    }
    if (parsed.schema !== "") {
      if (
        parsed.schema.trim() === "" ||
        (!isQuoted && /^\.+$/.test(parsed.schema.trim()))
      ) {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
}

/**
 * Validate that a table (or view) exists.
 * Throws TABLE_NOT_FOUND if not found in sqlite_master.
 */
export async function validateTableExists(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = true,
): Promise<{ schema: string; table: string }> {
  validateIdentifierReference(tableName);
  const trimmedTableName = tableName.trim();
  const parsed = parseTableReference(trimmedTableName);
  const schema: string | null =
    parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : null;
  const table =
    parsed.schema === "" ? unquoteIdentifier(trimmedTableName) : parsed.table;

  let pragmaQuery =
    "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)";

  let mappedTable = table;
  if (table.toLowerCase() === "sqlite_master") mappedTable = "sqlite_schema";
  if (table.toLowerCase() === "sqlite_temp_master")
    mappedTable = "sqlite_temp_schema";

  const params: unknown[] = [mappedTable];

  if (schema !== null) {
    pragmaQuery += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }

  let tableCheck = await adapter.executeReadQuery(pragmaQuery, params);

  if ((!tableCheck.rows || tableCheck.rows.length === 0) && schema !== null) {
    // If schema-qualified lookup failed, fall back to checking if tableName itself
    // is a table name containing literal dots in the available schemas (e.g. "dot.test")
    const unquoted = unquoteIdentifier(trimmedTableName);
    const fallbackCheck = await adapter.executeReadQuery(
      "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)",
      [unquoted],
    );
    if (fallbackCheck.rows && fallbackCheck.rows.length > 0) {
      tableCheck = fallbackCheck;
    }
  }

  if (!tableCheck.rows || tableCheck.rows.length === 0) {
    // Fallback for outer-quoted schema-qualified references (e.g. '"main.test_locations"')
    const innerParsed = parseTableReference(table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== "" &&
      !/^\.+$/.test(innerParsed.table.trim()) &&
      (schema === null ||
        innerParsed.schema.toLowerCase() === schema.toLowerCase())
    ) {
      let innerMappedTable = innerParsed.table;
      if (innerMappedTable.toLowerCase() === "sqlite_master")
        innerMappedTable = "sqlite_schema";
      if (innerMappedTable.toLowerCase() === "sqlite_temp_master")
        innerMappedTable = "sqlite_temp_schema";
      const innerCheck = await adapter.executeReadQuery(
        "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
        [innerMappedTable, innerParsed.schema],
      );
      if (innerCheck.rows && innerCheck.rows.length > 0) {
        tableCheck = innerCheck;
      }
    }
  }

  if (
    allowSwappedSchema &&
    (!tableCheck.rows || tableCheck.rows.length === 0) &&
    schema !== null
  ) {
    // Fallback for swapped (table, schema) references (e.g. '"test_locations"."main"' or '"aux_tbl"."aux_db"')
    let swappedMappedTable = schema;
    if (swappedMappedTable.toLowerCase() === "sqlite_master")
      swappedMappedTable = "sqlite_schema";
    if (swappedMappedTable.toLowerCase() === "sqlite_temp_master")
      swappedMappedTable = "sqlite_temp_schema";
    const swappedCheck = await adapter.executeReadQuery(
      "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
      [swappedMappedTable, table],
    );
    if (swappedCheck.rows && swappedCheck.rows.length > 0) {
      tableCheck = swappedCheck;
    }
  }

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

  // SQLite resolves tables in the order: temp, main, attached databases.
  // We mimic this resolution if multiple schemas match.
  let resolvedRow = tableCheck.rows[0];
  if (tableCheck.rows.length > 1) {
    const tempRow = tableCheck.rows.find(
      (r) => String(r["schema"]).toLowerCase() === "temp",
    );
    const mainRow = tableCheck.rows.find(
      (r) => String(r["schema"]).toLowerCase() === "main",
    );
    resolvedRow = tempRow ?? mainRow ?? tableCheck.rows[0];
  }

  if (!resolvedRow) {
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

  const rowSchema =
    typeof resolvedRow["schema"] === "string" ? resolvedRow["schema"] : "";
  const rowName =
    typeof resolvedRow["name"] === "string" ? resolvedRow["name"] : "";

  return {
    schema:
      rowSchema !== "" && rowSchema !== "undefined" ? rowSchema : (schema ?? ""),
    table: rowName !== "" && rowName !== "undefined" ? rowName : table,
  };
}
