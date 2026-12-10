/**
 * Table Validation Utilities
 *
 * Shared functions for validating identifier syntax and table existence.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ReadAdapter } from "./schema/schema-resolution.js";
import type { QueryResult } from "../../../types/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemTable,
} from "./schema/system-filters.js";

/**
 * Validate that a raw table or column reference does not contain null bytes,
 * empty quoted identifiers, or incomplete schema.table dot syntax.
 * Throws InvalidIdentifierError (code: INVALID_IDENTIFIER) if malformed.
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

const PRAGMA_TABLE_LIST_BASE =
  "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)";

function mapSqliteMasterName(table: string): string {
  const lower = table.toLowerCase();
  if (lower === "sqlite_master") return "sqlite_schema";
  if (lower === "sqlite_temp_master") return "sqlite_temp_schema";
  return table;
}

function throwTableNotFound(tableName: string): never {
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

async function runTableLookupFallbacks(
  adapter: SqliteAdapter,
  trimmedTableName: string,
  schema: string | null,
  table: string,
  allowSwappedSchema: boolean,
  initialCheck: QueryResult,
): Promise<QueryResult> {
  let tableCheck = initialCheck;

  if ((!tableCheck.rows || tableCheck.rows.length === 0) && schema !== null) {
    // If schema-qualified lookup failed, fall back to checking if tableName itself
    // is a table name containing literal dots in the available schemas (e.g. "dot.test")
    const unquoted = unquoteIdentifier(trimmedTableName);
    const fallbackCheck = await adapter.executeReadQuery(
      PRAGMA_TABLE_LIST_BASE,
      [unquoted],
    );
    if (fallbackCheck.rows && fallbackCheck.rows.length > 0) {
      tableCheck = fallbackCheck;
    }
  }

  if (!tableCheck.rows || tableCheck.rows.length === 0) {
    // Fallback for outer-quoted schema-qualified references (e.g. '"main.test_locations"')
    const innerParsed = parseTableReference(table);
    const hasInnerParts =
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== "" &&
      !/^\.+$/.test(innerParsed.table.trim()) &&
      (schema === null ||
        innerParsed.schema.toLowerCase() === schema.toLowerCase());
    if (hasInnerParts && innerParsed.schema !== undefined) {
      const innerMappedTable = mapSqliteMasterName(innerParsed.table);
      const innerCheck = await adapter.executeReadQuery(
        `${PRAGMA_TABLE_LIST_BASE} AND LOWER(schema) = LOWER(?)`,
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
    const swappedMappedTable = mapSqliteMasterName(schema);
    const swappedCheck = await adapter.executeReadQuery(
      `${PRAGMA_TABLE_LIST_BASE} AND LOWER(schema) = LOWER(?)`,
      [swappedMappedTable, table],
    );
    if (swappedCheck.rows && swappedCheck.rows.length > 0) {
      tableCheck = swappedCheck;
    }
  }

  return tableCheck;
}

function resolvePreferredTableRow(
  rows: Record<string, unknown>[],
  tableName: string,
  schema: string | null,
  table: string,
): { schema: string; table: string } {
  // SQLite resolves tables in the order: temp, main, attached databases.
  // We mimic this resolution if multiple schemas match.
  let resolvedRow = rows[0];
  if (rows.length > 1) {
    const tempRow = rows.find(
      (r) => String(r["schema"]).toLowerCase() === "temp",
    );
    const mainRow = rows.find(
      (r) => String(r["schema"]).toLowerCase() === "main",
    );
    resolvedRow = tempRow ?? mainRow ?? rows[0];
  }

  if (!resolvedRow) {
    throwTableNotFound(tableName);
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

/**
 * Validate that a table (or view) exists.
 * Throws TABLE_NOT_FOUND if the table or view does not exist.
 */
export async function validateTableExists(
  adapter: SqliteAdapter,
  tableName: string,
  allowSwappedSchema = false,
): Promise<{ schema: string; table: string }> {
  validateIdentifierReference(tableName);
  const trimmedTableName = tableName.trim();
  const parsed = parseTableReference(trimmedTableName);
  const schema: string | null =
    parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : null;
  const table =
    parsed.schema === "" ? unquoteIdentifier(trimmedTableName) : parsed.table;

  const mappedTable = mapSqliteMasterName(table);
  let pragmaQuery = PRAGMA_TABLE_LIST_BASE;
  const params: unknown[] = [mappedTable];
  if (schema !== null) {
    pragmaQuery += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }

  const initialCheck = await adapter.executeReadQuery(pragmaQuery, params);
  const tableCheck = await runTableLookupFallbacks(
    adapter,
    trimmedTableName,
    schema,
    table,
    allowSwappedSchema,
    initialCheck,
  );

  if (!tableCheck.rows || tableCheck.rows.length === 0) {
    throwTableNotFound(tableName);
  }

  return resolvePreferredTableRow(tableCheck.rows, tableName, schema, table);
}

/**
 * Reject direct data mutations targeting virtual-table shadow tables.
 */
export async function assertNotShadowTableTarget(
  adapter: ReadAdapter,
  schemaName: string,
  tableName: string,
  displayTable: string,
  action = "modify",
): Promise<void> {
  const shadowTablesLower = await collectShadowTablesInSchema(
    adapter,
    schemaName,
  );
  if (shadowTablesLower.has(tableName.toLowerCase())) {
    throw new ValidationError(
      `Cannot ${action} virtual-table shadow table '${displayTable}'`,
      "SHADOW_TABLE_PROTECTED",
    );
  }
}

/**
 * Reject direct data mutations targeting SQLite/SpatiaLite system tables or
 * virtual-table shadow tables.
 */
export async function assertMutableTableTarget(
  adapter: ReadAdapter,
  schemaName: string,
  tableName: string,
  displayTable: string,
  action = "modify",
): Promise<void> {
  if (
    tableName.toLowerCase().startsWith("sqlite_") ||
    isSpatialiteSystemTable(tableName)
  ) {
    throw new ValidationError(
      `Cannot ${action} system table '${displayTable}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }
  await assertNotShadowTableTarget(
    adapter,
    schemaName,
    tableName,
    displayTable,
    action,
  );
}
