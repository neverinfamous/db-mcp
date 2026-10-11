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
import { parseTableReference } from "../../../../utils/identifiers.js";

// =============================================================================
// Table Existence Validation (P154 Pattern)
// =============================================================================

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
