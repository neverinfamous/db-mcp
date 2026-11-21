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
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import {
  validateIdentifierReference,
  validateTableExists,
} from "./table-validation.js";

export {
  validateIdentifierReference,
  validateTableExists,
} from "./table-validation.js";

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
  allowSwappedSchema = true,
): Promise<string> {
  // First check if the table exists
  const resolved = await validateTableExists(
    adapter,
    tableName,
    allowSwappedSchema,
  );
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
  const preferExactLiteral =
    colParsed.schema === undefined ||
    colParsed.schema === "" ||
    (table.includes(".") &&
      colParsed.schema.toLowerCase() !== table.toLowerCase() &&
      !colNameToCheck.includes(".") &&
      (colParsed.schema.toLowerCase() !== schema?.toLowerCase() ||
        unquotedCol.toLowerCase().startsWith(`${table.toLowerCase()}.`)));
  if (preferExactLiteral) {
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
  allowSwappedSchema = true,
): Promise<string[]> {
  // Validate table existence once
  const resolved = await validateTableExists(
    adapter,
    tableName,
    allowSwappedSchema,
  );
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
      (table.includes(".") &&
        colParsed.schema.toLowerCase() !== table.toLowerCase() &&
        colParsed.schema.toLowerCase() !== schema?.toLowerCase() &&
        !unquoted.startsWith(`${table.toLowerCase()}.`));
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
