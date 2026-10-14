/**
 * SQLite Core Tools - Convenience Schemas
 *
 * Zod schemas and preprocessors for convenience operations:
 * Upsert, BatchInsert, Count, Exists, Truncate.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ErrorCategory,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

// =============================================================================
// Table Existence Validation (P154 Pattern)
// =============================================================================

/**
 * Check if an unquoted dotted table name actually refers to a literal table in main.
 */
async function isLiteralDottedTableInMain(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<boolean> {
  const literalName = unquoteIdentifier(tableName);
  const fallbackResult = await adapter.executeReadQuery(
    `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = 'main' LIMIT 1`,
    [literalName],
  );
  return (fallbackResult.rows?.length ?? 0) > 0;
}

/**
 * Quote a table reference for convenience tools, preserving literal dots when the table exists in main.
 */
export async function quoteConvenienceTable(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<string> {
  const parsed = parseTableReference(tableName);
  if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
    const schemaCheck = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1`,
      [parsed.table, parsed.schema],
    );
    if ((schemaCheck.rows?.length ?? 0) === 0 && (await isLiteralDottedTableInMain(adapter, tableName))) {
      return quoteSingleIdentifier(unquoteIdentifier(tableName));
    }
  }
  return quoteIdentifier(tableName);
}

/**
 * Validate that a table exists before executing operations.
 * Throws a high-signal error instead of letting raw SQLite
 * "no such table" errors propagate.
 */
export async function validateConvenienceTableExists(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<ErrorResponse | null> {
  let schema: string | null = null;
  const parsed = parseTableReference(tableName);
  const table = parsed.table;
  if (parsed.schema) {
    schema = parsed.schema;
  }

  let mappedTable = table;
  if (table.toLowerCase() === "sqlite_master") mappedTable = "sqlite_schema";
  if (table.toLowerCase() === "sqlite_temp_master") mappedTable = "sqlite_temp_schema";

  let tableSql = `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`;
  const params: unknown[] = [mappedTable];
  if (schema) {
    tableSql += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }
  tableSql += " LIMIT 1";

  const result = await adapter.executeReadQuery(tableSql, params);

  if (!result.rows || result.rows.length === 0) {
    if (schema && schema.toLowerCase() !== "main" && (await isLiteralDottedTableInMain(adapter, tableName))) {
      return null;
    }
    return {
      success: false,
      error: `Table '${tableName}' does not exist`,
      code: "TABLE_NOT_FOUND",
      category: ErrorCategory.RESOURCE,
      suggestion:
        "Table or view does not exist. Run sqlite_list_tables to see available tables.",
      details: undefined,
      recoverable: false,
    };
  }
  return null;
}

// =============================================================================
// Common Preprocessors
// =============================================================================

/**
 * Preprocess table parameters:
 * - Alias: tableName/name → table
 */
export function preprocessTableParams(input: unknown): unknown {
  return resolveAliases(input, { tableName: "table", name: "table" });
}

// =============================================================================
// Upsert Schema
// =============================================================================
