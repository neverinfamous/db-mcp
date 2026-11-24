/**
 * Vector Create Table Helpers
 *
 * Extracted identifier validation, additional column building, and existing
 * table verification helpers for `sqlite_vector_create_table`.
 */

import { databaseNotFoundError } from "../schema/system-filters.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  validateColumnType,
  parseTableReference,
  sanitizeIdentifier,
  unquoteIdentifier,
  InvalidIdentifierError,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ValidationError } from "../../../../utils/errors/index.js";

function isQuotedPart(part: string): boolean {
  const t = part.trim();
  return (
    t.length >= 2 &&
    unquoteIdentifier(t) !== t &&
    ((t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'")) ||
      (t.startsWith("`") && t.endsWith("`")) ||
      (t.startsWith("[") && t.endsWith("]")))
  );
}

function isSafeIdentifierPart(
  rawPart: string,
  unquotedPart: string,
  allowDottedTable = false,
): boolean {
  if (
    unquotedPart.includes("\x00") ||
    /[;'"`\\]|--|\/\*|\*\//.test(unquotedPart)
  ) {
    return false;
  }
  if (isQuotedPart(rawPart)) {
    quoteSingleIdentifier(unquotedPart);
    return true;
  }
  if (allowDottedTable) {
    return /^\.?[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
      rawPart.trim(),
    );
  }
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawPart.trim());
}

async function resolveNonBuiltinSchema(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  rawUnquotedTable: string,
  hasExplicitSchemaParam: boolean,
  isCodeMode: boolean,
): Promise<{ schema?: string; table: string }> {
  if (
    parsed.schema === undefined ||
    parsed.schema.toLowerCase() === "main" ||
    parsed.schema.toLowerCase() === "temp"
  ) {
    return parsed;
  }

  let dbNames = ["main", "temp"];
  try {
    const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
    const fetchedNames = (dbsResult.rows ?? [])
      .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
      .filter(Boolean);
    for (const name of fetchedNames) {
      if (!dbNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
        dbNames.push(name);
      }
    }
  } catch {
    dbNames = ["main", "temp"];
  }

  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
  );
  if (matchedDb) {
    return { schema: matchedDb, table: parsed.table };
  }
  const swappedDb = dbNames.find(
    (n) => n.toLowerCase() === parsed.table.toLowerCase(),
  );
  if (isCodeMode && swappedDb && hasExplicitSchemaParam) {
    return { schema: swappedDb, table: parsed.schema };
  }
  if (hasExplicitSchemaParam) {
    throw databaseNotFoundError(parsed.schema);
  }
  return { table: rawUnquotedTable };
}

export async function resolveCreateTableReference(
  adapter: SqliteAdapter,
  rawTableName: string,
  hasExplicitSchemaParam: boolean,
  isCodeMode: boolean,
): Promise<{ schema?: string; table: string; quotedTableName: string }> {
  const trimmedInputTable = rawTableName.trim();
  const rawUnquotedTable = unquoteIdentifier(trimmedInputTable);
  if (rawUnquotedTable.trim() === "") {
    throw new InvalidIdentifierError(
      rawTableName,
      "Identifier cannot be empty or whitespace",
    );
  }

  let parsed = parseTableReference(trimmedInputTable);
  if (parsed.schema === "") {
    if (/^(""|''|``|\[\])\./.test(trimmedInputTable)) {
      throw new InvalidIdentifierError(
        rawTableName,
        "Schema or table name cannot be empty",
      );
    }
    parsed = { table: rawUnquotedTable };
  }
  if (parsed.table.trim() === "") {
    throw new InvalidIdentifierError(
      rawTableName,
      "Schema or table name cannot be empty",
    );
  }

  parsed = await resolveNonBuiltinSchema(
    adapter,
    parsed,
    rawUnquotedTable,
    hasExplicitSchemaParam,
    isCodeMode,
  );

  if (parsed.schema !== undefined) {
    const dotIdx = trimmedInputTable.indexOf(".");
    const rawSchemaPart =
      dotIdx !== -1 ? trimmedInputTable.slice(0, dotIdx) : parsed.schema;
    const rawTablePart =
      dotIdx !== -1 ? trimmedInputTable.slice(dotIdx + 1) : parsed.table;
    if (
      !isSafeIdentifierPart(rawSchemaPart, parsed.schema, false) ||
      !isSafeIdentifierPart(rawTablePart, parsed.table, true)
    ) {
      sanitizeIdentifier(trimmedInputTable);
    }
  } else if (!isSafeIdentifierPart(trimmedInputTable, rawUnquotedTable, true)) {
    sanitizeIdentifier(trimmedInputTable);
  }

  const lowerTableName = parsed.table.toLowerCase();
  if (
    lowerTableName.startsWith("sqlite_") ||
    lowerTableName.startsWith("_mcp_")
  ) {
    throw new ValidationError(
      `Table names starting with 'sqlite_' or '_mcp_' are reserved for internal use`,
      "INVALID_IDENTIFIER",
    );
  }

  const quotedTableName = parsed.schema
    ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
    : quoteSingleIdentifier(parsed.table);
  return { ...parsed, quotedTableName };
}

export async function lookupExistingTableRow(
  adapter: SqliteAdapter,
  schema: string | undefined,
  unqualifiedName: string,
): Promise<Record<string, unknown> | undefined> {
  if (schema?.toLowerCase() === "temp") {
    const res = await adapter.executeReadQuery(
      `SELECT type, name FROM sqlite_temp_master WHERE name COLLATE NOCASE = ?`,
      [unqualifiedName],
    );
    return res.rows?.[0];
  }
  if (schema?.toLowerCase() === "main") {
    const res = await adapter.executeReadQuery(
      `SELECT type, name FROM sqlite_master WHERE name COLLATE NOCASE = ?`,
      [unqualifiedName],
    );
    return res.rows?.[0];
  }
  if (schema) {
    const res = await adapter.executeReadQuery(
      `SELECT type, name FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE name COLLATE NOCASE = ?`,
      [unqualifiedName],
    );
    return res.rows?.[0];
  }
  const res = await adapter.executeReadQuery(
    `SELECT type, name FROM sqlite_temp_master WHERE name COLLATE NOCASE = ? UNION ALL SELECT type, name FROM sqlite_master WHERE name COLLATE NOCASE = ?`,
    [unqualifiedName, unqualifiedName],
  );
  return res.rows?.[0];
}

function resolveAdditionalColumnName(
  rawName: string,
  unqualifiedTable: string,
  schema: string | undefined,
): string {
  const rawColTrimmed = rawName.trim();
  let unquotedCol = unquoteIdentifier(rawColTrimmed).trim();
  const colParsed = parseTableReference(rawColTrimmed);
  if (colParsed.schema === undefined) return unquotedCol;

  const tblPrefix = `${unqualifiedTable.toLowerCase()}.`;
  const schemaTblPrefix = schema
    ? `${schema.toLowerCase()}.${tblPrefix}`
    : "";

  if (
    colParsed.schema.toLowerCase() === unqualifiedTable.toLowerCase() &&
    colParsed.table.trim() !== ""
  ) {
    return colParsed.table.trim();
  }
  if (colParsed.schema.toLowerCase() === schema?.toLowerCase()) {
    const subColParsed = parseTableReference(colParsed.table);
    const innerUnquoted = unquoteIdentifier(colParsed.table).trim();
    if (
      subColParsed.schema?.toLowerCase() === unqualifiedTable.toLowerCase() &&
      subColParsed.table.trim() !== ""
    ) {
      return subColParsed.table.trim();
    }
    if (
      innerUnquoted.toLowerCase().startsWith(tblPrefix) &&
      innerUnquoted.length > tblPrefix.length
    ) {
      return unquoteIdentifier(innerUnquoted.slice(tblPrefix.length)).trim();
    }
    return unquotedCol;
  }
  if (
    schemaTblPrefix !== "" &&
    unquotedCol.toLowerCase().startsWith(schemaTblPrefix) &&
    unquotedCol.length > schemaTblPrefix.length
  ) {
    unquotedCol = unquoteIdentifier(
      unquotedCol.slice(schemaTblPrefix.length),
    ).trim();
  } else if (
    unquotedCol.toLowerCase().startsWith(tblPrefix) &&
    unquotedCol.length > tblPrefix.length
  ) {
    unquotedCol = unquoteIdentifier(unquotedCol.slice(tblPrefix.length)).trim();
  }
  return unquotedCol;
}

export function buildAdditionalColumnDefs(
  additionalColumns: { name: string; type: string }[],
  unqualifiedTable: string,
  schema: string | undefined,
): { columnDefs: string[]; requestedAdditionalCols: string[] } {
  const columnDefs: string[] = [];
  const requestedAdditionalCols: string[] = [];
  const reservedNames = new Set([
    "id",
    "vector",
    "dimensions",
    "_version",
    "rowid",
    "_rowid_",
    "oid",
  ]);
  const seenCols = new Set<string>();
  const strictTypes = ["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"];

  for (const col of additionalColumns) {
    const unquotedCol = resolveAdditionalColumnName(
      col.name,
      unqualifiedTable,
      schema,
    );
    if (unquotedCol === "") {
      throw new ValidationError(
        `Invalid column name '${col.name}': column name cannot be empty or whitespace`,
        "INVALID_IDENTIFIER",
      );
    }
    if (
      unquotedCol.includes("\x00") ||
      /[;'"`\\]|--|\/\*|\*\//.test(unquotedCol)
    ) {
      throw new ValidationError(
        `Invalid column name '${col.name}': contains prohibited characters`,
        "INVALID_IDENTIFIER",
      );
    }
    const lowerCol = unquotedCol.toLowerCase();
    if (reservedNames.has(lowerCol)) {
      throw new ValidationError(
        `Column name '${col.name}' is reserved in vector tables`,
      );
    }
    if (seenCols.has(lowerCol)) {
      throw new ValidationError(
        `Duplicate column name '${col.name}' in additionalColumns`,
      );
    }
    seenCols.add(lowerCol);
    requestedAdditionalCols.push(unquotedCol);

    const trimmedType = col.type.trim();
    if (trimmedType === "") {
      throw new ValidationError(
        `Invalid type '${col.type}' for column '${col.name}': Column type cannot be empty`,
      );
    }
    let safeType: string;
    try {
      const upperType = validateColumnType(trimmedType).toUpperCase();
      safeType = strictTypes.includes(upperType) ? upperType : "ANY";
    } catch (error: unknown) {
      throw new ValidationError(
        `Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    columnDefs.push(`${quoteSingleIdentifier(unquotedCol)} ${safeType}`);
  }
  return { columnDefs, requestedAdditionalCols };
}

export async function verifyExistingVectorTable(
  adapter: SqliteAdapter,
  existingRow: Record<string, unknown>,
  rawTableName: string,
  schema: string | undefined,
  table: string,
  requestedDimensions: number,
  expectedDims: number | undefined,
  hasDimsColumn: boolean,
  requestedAdditionalCols: string[],
): Promise<void> {
  const objType = rowString(existingRow, "type");
  if (objType !== "table") {
    throw new ValidationError(
      `Cannot create vector table '${rawTableName}' because an object of type '${objType}' already exists with that name`,
    );
  }
  const pragmaQuery = schema
    ? `PRAGMA ${quoteSingleIdentifier(schema)}.table_xinfo(${quoteSingleIdentifier(table)})`
    : `PRAGMA table_xinfo(${quoteSingleIdentifier(table)})`;
  const pragma = await adapter.executeReadQuery(pragmaQuery);
  const pragmaRows = Array.isArray(pragma.rows) ? pragma.rows : [];
  const hasPragmaCols =
    pragmaRows.length > 0 && pragmaRows[0]?.["name"] !== undefined;
  const cols = hasPragmaCols
    ? pragmaRows.map((r) =>
        typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
      )
    : [];
  if (
    (hasPragmaCols || expectedDims === undefined) &&
    (!cols.includes("id") || !cols.includes("vector"))
  ) {
    throw new ValidationError(
      `Table '${rawTableName}' already exists but is not a valid vector table (missing 'id' or 'vector' columns)`,
    );
  }
  if (expectedDims !== undefined && expectedDims !== requestedDimensions) {
    throw new ValidationError(
      `Vector table '${rawTableName}' already exists with ${expectedDims} dimensions (requested ${requestedDimensions})`,
    );
  }
  if (expectedDims === undefined && !hasDimsColumn) {
    throw new ValidationError(
      `Table '${rawTableName}' already exists but is missing the 'dimensions' column. Cannot ensure requested dimensions.`,
    );
  }
  if (hasPragmaCols && requestedAdditionalCols.length > 0) {
    const missingAdditional = requestedAdditionalCols.filter(
      (c) => !cols.includes(c.toLowerCase()),
    );
    if (missingAdditional.length > 0) {
      throw new ValidationError(
        `Vector table '${rawTableName}' already exists but is missing requested additional column(s): ${missingAdditional.join(", ")}`,
      );
    }
  }
}
