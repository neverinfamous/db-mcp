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
): Promise<{ schema: string; table: string }> {
  validateIdentifierReference(tableName);
  const trimmedTableName = tableName.trim();
  const parsed = parseTableReference(trimmedTableName);
  const schema: string | null =
    parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : null;
  const table =
    parsed.schema === "" ? unquoteIdentifier(trimmedTableName) : parsed.table;

  let pragmaQuery = "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)";
  
  let mappedTable = table;
  if (table.toLowerCase() === "sqlite_master") mappedTable = "sqlite_schema";
  if (table.toLowerCase() === "sqlite_temp_master") mappedTable = "sqlite_temp_schema";

  const params: unknown[] = [mappedTable];

  if (schema) {
    pragmaQuery += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }

  let tableCheck = await adapter.executeReadQuery(pragmaQuery, params);

  if ((!tableCheck.rows || tableCheck.rows.length === 0) && schema) {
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
      (!schema || innerParsed.schema.toLowerCase() === schema.toLowerCase())
    ) {
      let innerMappedTable = innerParsed.table;
      if (innerMappedTable.toLowerCase() === "sqlite_master") innerMappedTable = "sqlite_schema";
      if (innerMappedTable.toLowerCase() === "sqlite_temp_master") innerMappedTable = "sqlite_temp_schema";
      const innerCheck = await adapter.executeReadQuery(
        "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
        [innerMappedTable, innerParsed.schema],
      );
      if (innerCheck.rows && innerCheck.rows.length > 0) {
        tableCheck = innerCheck;
      }
    }
  }

  if ((!tableCheck.rows || tableCheck.rows.length === 0) && schema) {
    // Fallback for swapped (table, schema) references (e.g. '"test_locations"."main"' or '"aux_tbl"."aux_db"')
    let swappedMappedTable = schema;
    if (swappedMappedTable.toLowerCase() === "sqlite_master") swappedMappedTable = "sqlite_schema";
    if (swappedMappedTable.toLowerCase() === "sqlite_temp_master") swappedMappedTable = "sqlite_temp_schema";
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
    const tempRow = tableCheck.rows.find((r) => String(r["schema"]).toLowerCase() === "temp");
    const mainRow = tableCheck.rows.find((r) => String(r["schema"]).toLowerCase() === "main");
    resolvedRow = tempRow ?? mainRow ?? tableCheck.rows[0];
  }

  if (!resolvedRow) {
    throw new ResourceNotFoundError(
      `Table '${tableName}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: tableName,
      }
    );
  }

  const rowSchema =
    typeof resolvedRow["schema"] === "string" ? resolvedRow["schema"] : "";
  const rowName =
    typeof resolvedRow["name"] === "string" ? resolvedRow["name"] : "";

  return {
    schema: rowSchema !== "" && rowSchema !== "undefined" ? rowSchema : (schema ?? ""),
    table: rowName !== "" && rowName !== "undefined" ? rowName : table,
  };
}

/**
 * Validate that a column exists in a table.
 * Prevents silent success when SQLite treats quoted nonexistent identifiers as string literals.
 */
function extractColumnCandidate(
  columnName: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): { colParsed: { schema?: string; table: string }; colNameToCheck: string } {
  const rawUnquoted = unquoteIdentifier(columnName);
  const tablePrefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${tablePrefix}`
    : "";
  const colParsed = parseTableReference(columnName);
  if (
    schemaTablePrefix !== "" &&
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return {
      colParsed,
      colNameToCheck: unquoteIdentifier(
        rawUnquoted.slice(schemaTablePrefix.length),
      ),
    };
  }
  if (
    rawUnquoted.toLowerCase().startsWith(tablePrefix) &&
    rawUnquoted.length > tablePrefix.length
  ) {
    return {
      colParsed,
      colNameToCheck: unquoteIdentifier(rawUnquoted.slice(tablePrefix.length)),
    };
  }
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return { colParsed, colNameToCheck: colParsed.table };
    }
    if (
      !resolvedSchema ||
      colParsed.schema.toLowerCase() === resolvedSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(colParsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
        innerUnquoted.length > tablePrefix.length
      ) {
        return {
          colParsed,
          colNameToCheck: unquoteIdentifier(
            innerUnquoted.slice(tablePrefix.length),
          ),
        };
      }
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase() &&
        innerParsed.table !== ""
      ) {
        return { colParsed, colNameToCheck: innerParsed.table };
      }
    }
  }
  const colNameToCheck =
    colParsed.schema === "" ||
    (colParsed.schema !== undefined &&
      colParsed.schema.toLowerCase() !== resolvedTableName.toLowerCase())
      ? rawUnquoted
      : colParsed.table;
  return { colParsed, colNameToCheck };
}

/**
 * Validate that a column exists in a table.
 * Prevents silent success when SQLite treats quoted nonexistent identifiers as string literals.
 */
export async function validateColumnExists(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<string> {
  // First check if the table exists
  const resolved = await validateTableExists(adapter, tableName);
  const schema: string | null = resolved.schema;
  const table = resolved.table;

  validateIdentifierReference(columnName);
  const { colParsed, colNameToCheck } = extractColumnCandidate(
    columnName,
    table,
    schema,
  );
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

  let pragmaQuery = "SELECT name FROM pragma_table_xinfo(?) WHERE LOWER(name) = LOWER(?) LIMIT 1";
  const params: unknown[] = [table, colNameToCheck];
  if (schema) {
    pragmaQuery = "SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) LIMIT 1";
    params.length = 0;
    params.push(table, schema, colNameToCheck);
  }

  const unquotedCol = unquoteIdentifier(columnName);
  if (
    colParsed.schema === undefined ||
    colParsed.schema === "" ||
    table.includes(".")
  ) {
    const exactParams: unknown[] = schema ? [table, schema, unquotedCol] : [table, unquotedCol];
    const exactResult = await adapter.executeReadQuery(pragmaQuery, exactParams);
    if (exactResult.rows && exactResult.rows.length > 0) {
      const matchedName = exactResult.rows[0]?.["name"];
      return typeof matchedName === "string" && matchedName !== "" ? matchedName : unquotedCol;
    }
  }

  let result = await adapter.executeReadQuery(pragmaQuery, params);
  if (
    (!result.rows || result.rows.length === 0) &&
    (colParsed.schema || unquotedCol.toLowerCase() !== colNameToCheck.toLowerCase())
  ) {
    const fallbackParams: unknown[] = schema ? [table, schema, unquotedCol] : [table, unquotedCol];
    const fallbackQuery = schema
      ? "SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) LIMIT 1"
      : "SELECT name FROM pragma_table_xinfo(?) WHERE LOWER(name) = LOWER(?) LIMIT 1";
    const fallbackResult = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
    if (fallbackResult.rows && fallbackResult.rows.length > 0) {
      result = fallbackResult;
    }
  }

  if (result.rows && result.rows.length > 0) {
    const matchedName = result.rows[0]?.["name"];
    return typeof matchedName === "string" && matchedName !== "" ? matchedName : colNameToCheck;
  }

  // Fallback to adapter.describeTable if pragma returned nothing
  try {
    const desc = await adapter.describeTable(tableName);
    const matchedCol = (desc.columns ?? []).find((c) => {
      const cName = c.name.toLowerCase();
      return (
        cName === colNameToCheck.toLowerCase() ||
        cName === unquoteIdentifier(columnName).toLowerCase() ||
        cName === columnName.toLowerCase()
      );
    });
    if (matchedCol) {
      return matchedCol.name;
    }
  } catch {
    // Ignore describeTable error and throw the not found below
  }

  const reportedCol =
    colParsed.schema !== undefined &&
    colParsed.schema !== "" &&
    colParsed.schema.toLowerCase() !== table.toLowerCase() &&
    !unquoteIdentifier(columnName).toLowerCase().startsWith(`${table.toLowerCase()}.`)
      ? unquoteIdentifier(columnName)
      : colNameToCheck;
  throw new ResourceNotFoundError(
    `Column '${reportedCol}' not found in table '${tableName}'`,
    "COLUMN_NOT_FOUND",
    {
      suggestion:
        "Column not found. Use sqlite_describe_table to see available columns.",
      resourceType: "column",
      resourceName: reportedCol,
    },
  );
}

/**
 * Validate that multiple columns exist in a table.
 * Optimized: validates table once, fetches all columns in a single
 * pragma_table_xinfo query, then checks membership in-memory.
 */
export async function validateColumnsExist(
  adapter: SqliteAdapter,
  tableName: string,
  columnNames: string[],
): Promise<string[]> {
  // Validate table existence once
  const resolved = await validateTableExists(adapter, tableName);
  const schema: string | null = resolved.schema;
  const table = resolved.table;

  let pragmaQuery = "SELECT name FROM pragma_table_xinfo(?)";
  const params: unknown[] = [table];
  if (schema) {
    pragmaQuery = "SELECT name FROM pragma_table_xinfo(?, ?)";
    params.length = 0;
    params.push(table, schema);
  }

  let pragmaResult;
  try {
    pragmaResult = await adapter.executeReadQuery(pragmaQuery, params);
  } catch {
    pragmaResult = { rows: [] };
  }
  const existingColumns = new Map<string, string>();
  for (const row of pragmaResult.rows ?? []) {
    if (typeof row["name"] === "string") {
      existingColumns.set(row["name"].toLowerCase(), row["name"]);
    }
  }

  // If pragma returned no columns, try describeTable as fallback
  if (existingColumns.size === 0) {
    try {
      const desc = await adapter.describeTable(tableName);
      for (const col of desc.columns ?? []) {
        existingColumns.set(col.name.toLowerCase(), col.name);
      }
    } catch {
      // ignore
    }
  }

  const resolvedColumns: string[] = [];

  for (const col of columnNames) {
    validateIdentifierReference(col);
    const { colParsed, colNameToCheck } = extractColumnCandidate(
      col,
      table,
      schema,
    );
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

    const rawUnquoted = unquoteIdentifier(col);
    const unquoted = rawUnquoted.toLowerCase();
    const candidateLower = colNameToCheck.toLowerCase();
    const colLower = col.toLowerCase();

    if (
      !existingColumns.has(candidateLower) &&
      !existingColumns.has(unquoted) &&
      !existingColumns.has(colLower)
    ) {
      // One last check: try describeTable if we haven't already
      try {
        const desc = await adapter.describeTable(tableName);
        for (const c of desc.columns ?? []) {
          existingColumns.set(c.name.toLowerCase(), c.name);
        }
      } catch {
        // ignore
      }
    }

    const preferExactLiteral =
      colParsed.schema === undefined ||
      colParsed.schema === "" ||
      table.includes(".");
    if (preferExactLiteral && existingColumns.has(unquoted)) {
      resolvedColumns.push(existingColumns.get(unquoted) ?? rawUnquoted);
      continue;
    }
    if (existingColumns.has(candidateLower)) {
      resolvedColumns.push(existingColumns.get(candidateLower) ?? colNameToCheck);
      continue;
    }
    if (existingColumns.has(unquoted)) {
      resolvedColumns.push(existingColumns.get(unquoted) ?? rawUnquoted);
      continue;
    }
    if (existingColumns.has(colLower)) {
      resolvedColumns.push(existingColumns.get(colLower) ?? col);
      continue;
    }

    const reportedCol =
      colParsed.schema !== undefined &&
      colParsed.schema !== "" &&
      colParsed.schema.toLowerCase() !== table.toLowerCase() &&
      !unquoted.startsWith(`${table.toLowerCase()}.`)
        ? rawUnquoted
        : colNameToCheck;
    throw new ResourceNotFoundError(
      `Column '${reportedCol}' not found in table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: reportedCol,
      },
    );
  }

  return resolvedColumns;
}
