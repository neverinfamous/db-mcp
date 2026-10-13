/**
 * Stats Helper Utilities
 *
 * Shared validation functions, types, and constants for statistics tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";

import { ValidationError } from "../../../../utils/errors/index.js";
import { parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";

/**
 * Valid enum values for handler-side validation.
 * Required enums use z.string() in schema + handler validation against these.
 */
export const VALID_STAT_TYPES = ["sum", "avg", "min", "max", "count"] as const;
export const VALID_TEST_TYPES = [
  "ttest_one",
  "ttest_two",
  "chi_square",
] as const;

// Re-export validateColumnExists from shared utility so existing consumers keep working
export { validateColumnExists, validateColumnsExist, validateTableExists } from "../column-validation.js";

/**
 * Numeric column types for validation.
 */
export const NUMERIC_TYPES = new Set([
  "integer",
  "int",
  "real",
  "float",
  "double",
  "numeric",
  "decimal",
  "number",
  "smallint",
  "bigint",
  "tinyint",
  "mediumint",
  "boolean",
  "bool",
]);

/**
 * Check if a column type string matches a known numeric type.
 */
export function isNumericType(typeStr: string): boolean {
  const lower = typeStr.trim().toLowerCase();
  if (lower === "" || lower === "any") return true;
  return [...NUMERIC_TYPES].some((nt) => lower === nt || lower.startsWith(nt));
}

/**
 * Validate that a column is a numeric type.
 * Returns a structured error object if not numeric, or null if validation passes.
 */
export async function validateNumericColumn(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<void> {
  const tableInfo = await adapter.describeTable(tableName);
  const columnMap = new Map(
    (tableInfo.columns ?? []).map((c) => [
      c.name.toLowerCase(),
      (c.type ?? "").toLowerCase(),
    ]),
  );
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const parsedCol = parseTableReference(columnName).table.toLowerCase();
  const colType = columnMap.get(columnName.toLowerCase()) ?? columnMap.get(unquotedCol) ?? columnMap.get(parsedCol) ?? "";

  if (!isNumericType(colType)) {
    throw new ValidationError(
      `Column '${columnName}' in table '${tableName}' is not numeric (type: ${colType || "unknown"}). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: columnName,
          tableName: tableName,
        },
      },
    );
  }
}

// =============================================================================
// Input Schemas
// =============================================================================

/**
 * Format a cell value for output, avoiding massive buffer or JSON bloat.
 */
export function formatCellValue(val: unknown): unknown {
  if (typeof val === 'number') {
    if (Number.isNaN(val)) return "NaN";
    if (!Number.isFinite(val)) return val > 0 ? "Infinity" : "-Infinity";
    return val;
  }
  if (val instanceof Uint8Array) {
    // Node.js Buffer extends Uint8Array, so this covers Buffers too
    return `<Binary Data: ${val.byteLength} bytes>`;
  }
  if (typeof val === 'string' && val.length > 256) {
    return val.substring(0, 256) + '... (truncated)';
  }
  if (typeof val === 'object' && val !== null) {
    try {
      const str = JSON.stringify(val);
      if (str.length > 256) return str.substring(0, 256) + '... (truncated)';
      return val;
    } catch {
      /* ignore */
    }
  }
  return val;
}
