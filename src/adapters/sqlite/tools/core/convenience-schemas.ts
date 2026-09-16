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
  let table = tableName;
  const parts = tableName.split(".");
  if (parts.length === 2 && parts[0] && parts[1]) {
    schema = parts[0];
    table = parts[1];
  } else if (parts.length > 2) {
    return {
      success: false,
      error: `Invalid table identifier: '${tableName}'`,
      code: "TABLE_NOT_FOUND",
      category: ErrorCategory.RESOURCE,
      suggestion: "Use 'table' or 'schema.table' format.",
      details: undefined,
      recoverable: false,
    };
  }

  let tableSql = `SELECT 1 FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`;
  const params: unknown[] = [table];
  if (schema) {
    tableSql += " AND LOWER(schema) = LOWER(?)";
    params.push(schema);
  }
  tableSql += " LIMIT 1";

  const result = await adapter.executeReadQuery(tableSql, params);

  if (!result.rows || result.rows.length === 0) {
    return {
      success: false,
      error: `DEBUG: schema=${schema} table=${table} tableName=${tableName}. Sql: ${tableSql}. Params: ${JSON.stringify(params)}`,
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
