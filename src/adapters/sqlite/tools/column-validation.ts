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

function buildSingleColumnPragmaLookup(
  table: string,
  schema: string | null,
  candidateCol: string,
): { query: string; params: unknown[] } {
  if (schema) {
    return {
      query:
        "SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) LIMIT 1",
      params: [table, schema, candidateCol],
    };
  }
  return {
    query:
      "SELECT name FROM pragma_table_xinfo(?) WHERE LOWER(name) = LOWER(?) LIMIT 1",
    params: [table, candidateCol],
  };
}

async function lookupColumnViaPragma(
  adapter: SqliteAdapter,
  table: string,
  schema: string | null,
  columnName: string,
  colParsed: { schema?: string; table: string },
  colNameToCheck: string,
): Promise<string | undefined> {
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
    const exactLookup = buildSingleColumnPragmaLookup(table, schema, unquotedCol);
    const exactResult = await adapter.executeReadQuery(
      exactLookup.query,
      exactLookup.params,
    );
    if (exactResult.rows && exactResult.rows.length > 0) {
      const matchedName = exactResult.rows[0]?.["name"];
      return typeof matchedName === "string" && matchedName !== ""
        ? matchedName
        : unquotedCol;
    }
  }

  const candidateLookup = buildSingleColumnPragmaLookup(
    table,
    schema,
    colNameToCheck,
  );
  let result = await adapter.executeReadQuery(
    candidateLookup.query,
    candidateLookup.params,
  );
  if (
    (!result.rows || result.rows.length === 0) &&
    (colParsed.schema ||
      unquotedCol.toLowerCase() !== colNameToCheck.toLowerCase())
  ) {
    const fallbackLookup = buildSingleColumnPragmaLookup(
      table,
      schema,
      unquotedCol,
    );
    const fallbackResult = await adapter.executeReadQuery(
      fallbackLookup.query,
      fallbackLookup.params,
    );
    if (fallbackResult.rows && fallbackResult.rows.length > 0) {
      result = fallbackResult;
    }
  }

  if (result.rows && result.rows.length > 0) {
    const matchedName = result.rows[0]?.["name"];
    return typeof matchedName === "string" && matchedName !== ""
      ? matchedName
      : colNameToCheck;
  }
  return undefined;
}

function throwInvalidColumnIdentifier(columnName: string): never {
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

function throwColumnNotFound(
  tableName: string,
  table: string,
  columnName: string,
  colParsed: { schema?: string; table: string },
  colNameToCheck: string,
): never {
  const unquoted = unquoteIdentifier(columnName);
  const reportedCol =
    colParsed.schema !== undefined &&
    colParsed.schema !== "" &&
    colParsed.schema.toLowerCase() !== table.toLowerCase() &&
    !unquoted.toLowerCase().startsWith(`${table.toLowerCase()}.`)
      ? unquoted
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

async function lookupColumnViaDescribe(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
  colNameToCheck: string,
): Promise<string | undefined> {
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
    return matchedCol?.name;
  } catch {
    return undefined;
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
  allowSwappedSchema = false,
): Promise<string> {
  const resolved = await validateTableExists(adapter, tableName, allowSwappedSchema);
  const schema: string | null = resolved.schema;
  const table = resolved.table;

  validateIdentifierReference(columnName);
  const { colParsed, colNameToCheck } = extractColumnCandidate(columnName, table, schema);
  if (!colNameToCheck) throwInvalidColumnIdentifier(columnName);

  const pragmaMatched = await lookupColumnViaPragma(
    adapter, table, schema, columnName, colParsed, colNameToCheck,
  );
  if (pragmaMatched !== undefined) return pragmaMatched;

  const describeMatched = await lookupColumnViaDescribe(
    adapter, tableName, columnName, colNameToCheck,
  );
  if (describeMatched !== undefined) return describeMatched;

  throwColumnNotFound(tableName, table, columnName, colParsed, colNameToCheck);
}

async function fetchTableColumnMap(
  adapter: SqliteAdapter,
  tableName: string,
  table: string,
  schema: string | null,
): Promise<Map<string, string>> {
  const pragmaQuery = schema
    ? "SELECT name FROM pragma_table_xinfo(?, ?)"
    : "SELECT name FROM pragma_table_xinfo(?)";
  const params: unknown[] = schema ? [table, schema] : [table];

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
  return existingColumns;
}

async function resolveSingleColumnFromMap(
  adapter: SqliteAdapter,
  tableName: string,
  table: string,
  schema: string | null,
  col: string,
  existingColumns: Map<string, string>,
): Promise<string> {
  validateIdentifierReference(col);
  const { colParsed, colNameToCheck } = extractColumnCandidate(col, table, schema);
  if (!colNameToCheck) throwInvalidColumnIdentifier(col);

  const rawUnquoted = unquoteIdentifier(col);
  const unquoted = rawUnquoted.toLowerCase();
  const candidateLower = colNameToCheck.toLowerCase();
  const colLower = col.toLowerCase();

  if (
    !existingColumns.has(candidateLower) &&
    !existingColumns.has(unquoted) &&
    !existingColumns.has(colLower)
  ) {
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
    return existingColumns.get(unquoted) ?? rawUnquoted;
  }
  if (existingColumns.has(candidateLower)) {
    return existingColumns.get(candidateLower) ?? colNameToCheck;
  }
  if (existingColumns.has(unquoted)) {
    return existingColumns.get(unquoted) ?? rawUnquoted;
  }
  if (existingColumns.has(colLower)) {
    return existingColumns.get(colLower) ?? col;
  }

  throwColumnNotFound(tableName, table, col, colParsed, colNameToCheck);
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
  allowSwappedSchema = false,
): Promise<string[]> {
  const resolved = await validateTableExists(adapter, tableName, allowSwappedSchema);
  const existingColumns = await fetchTableColumnMap(
    adapter, tableName, resolved.table, resolved.schema,
  );

  return columnNames.reduce<Promise<string[]>>(async (accPromise, col) => {
    const acc = await accPromise;
    const resolvedCol = await resolveSingleColumnFromMap(
      adapter, tableName, resolved.table, resolved.schema, col, existingColumns,
    );
    acc.push(resolvedCol);
    return acc;
  }, Promise.resolve([]));
}
