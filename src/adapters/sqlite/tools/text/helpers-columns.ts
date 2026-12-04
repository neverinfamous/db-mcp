/**
 * Text Tool Column & Rowid Helpers
 *
 * Table/column resolution, rowid alias detection, and rowid extraction.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  validateTableExists,
  validateColumnExists as baseValidateColumnExists,
  validateColumnsExist as baseValidateColumnsExist,
} from "../column-validation.js";

export { validateTableExists };

export const ROWID_ALIASES = ["rowid", "_rowid_", "oid"] as const;

/**
 * Fetch lowercase column names for a resolved table using pragma_table_xinfo.
 */
export async function getTableColumnSet(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<Set<string>> {
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  const hasSchema = tableCheck.schema !== "" && !isTempSystemTable;
  const pragmaQuery = hasSchema
    ? "SELECT name FROM pragma_table_xinfo(?, ?)"
    : "SELECT name FROM pragma_table_xinfo(?)";
  const params: unknown[] = hasSchema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  const cols = new Set<string>();
  try {
    const res = await adapter.executeReadQuery(pragmaQuery, params);
    for (const r of res.rows ?? []) {
      if (typeof r["name"] === "string") {
        cols.add(r["name"].toLowerCase());
      }
    }
  } catch {
    // ignore
  }
  return cols;
}

/**
 * Format a resolved table reference, preserving explicit schema qualification
 * (e.g. main.table when shadowed by temp.table).
 */
export function formatRegexTable(
  rawTableInput: string,
  tableCheck: { schema: string; table: string },
): string {
  const parsedInput = parseTableReference(rawTableInput);
  const hasExplicitSchema =
    parsedInput.schema !== undefined &&
    parsedInput.schema !== "" &&
    (parsedInput.schema.toLowerCase() === tableCheck.schema.toLowerCase() ||
      (parsedInput.table.toLowerCase() === tableCheck.schema.toLowerCase() &&
        parsedInput.schema.toLowerCase() === tableCheck.table.toLowerCase()));
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  if (
    tableCheck.schema &&
    !isTempSystemTable &&
    ((tableCheck.schema.toLowerCase() !== "main" &&
      tableCheck.schema.toLowerCase() !== "temp") ||
      hasExplicitSchema)
  ) {
    return `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`;
  }
  return quoteSingleIdentifier(tableCheck.table);
}

/**
 * Resolve a possibly table-qualified column reference against a resolved table name,
 * preserving literal dots in column names (including on dotted table names or columns
 * whose literal name starts with tableName + ".").
 */
export function resolveBareColumnName(
  colRef: string,
  resolvedTableName: string,
  existingColumns?: ReadonlySet<string>,
  resolvedSchema?: string,
): string {
  const rawUnquoted = unquoteIdentifier(colRef);
  if (existingColumns?.has(rawUnquoted.toLowerCase()) === true) {
    return rawUnquoted;
  }
  const effectiveSchema =
    resolvedSchema && resolvedSchema !== "" ? resolvedSchema : "main";
  const prefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix = `${effectiveSchema.toLowerCase()}.${resolvedTableName.toLowerCase()}.`;

  if (
    rawUnquoted.toLowerCase().startsWith(prefix) &&
    rawUnquoted.length > prefix.length
  ) {
    return unquoteIdentifier(rawUnquoted.slice(prefix.length));
  }
  if (
    rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    rawUnquoted.length > schemaTablePrefix.length
  ) {
    return unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length));
  }
  const colParsed = parseTableReference(colRef);
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return colParsed.table;
    }
    if (
      resolvedSchema === undefined ||
      colParsed.schema.toLowerCase() === effectiveSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(colParsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(prefix) &&
        innerUnquoted.length > prefix.length
      ) {
        return unquoteIdentifier(innerUnquoted.slice(prefix.length));
      }
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema?.toLowerCase() === resolvedTableName.toLowerCase()
      ) {
        return innerParsed.table;
      }
    }
  }
  return rawUnquoted;
}

export async function hasImplicitRowid(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolved: { schema: string; table: string },
  rowidCol: string,
): Promise<boolean> {
  const safeTable = formatRegexTable(rawTableInput, resolved);
  const lower = rowidCol.toLowerCase();
  const safeCol = (ROWID_ALIASES as readonly string[]).includes(lower)
    ? lower
    : quoteSingleIdentifier(rowidCol);
  try {
    await adapter.executeReadQuery(
      `SELECT ${safeCol} FROM ${safeTable} LIMIT 0`,
    );
    return true;
  } catch {
    return false;
  }
}

export async function validateColumnExists(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<string> {
  try {
    return await baseValidateColumnExists(adapter, tableName, columnName);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName);
    const bareCol = resolveBareColumnName(
      columnName,
      resolved.table,
      undefined,
      resolved.schema,
    );
    if (
      (ROWID_ALIASES as readonly string[]).includes(bareCol.toLowerCase()) &&
      (await hasImplicitRowid(adapter, tableName, resolved, bareCol))
    ) {
      return bareCol;
    }
    throw err;
  }
}

export async function validateColumnsExist(
  adapter: SqliteAdapter,
  tableName: string,
  columnNames: string[],
): Promise<string[]> {
  try {
    return await baseValidateColumnsExist(adapter, tableName, columnNames);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName);
    const bareCols = columnNames.map((col) =>
      resolveBareColumnName(
        col,
        resolved.table,
        undefined,
        resolved.schema,
      ),
    );
    const rowidResults = await Promise.all(
      bareCols.map((bareCol) =>
        (ROWID_ALIASES as readonly string[]).includes(bareCol.toLowerCase())
          ? hasImplicitRowid(adapter, tableName, resolved, bareCol)
          : Promise.resolve(false),
      ),
    );
    const nonRowidCols: string[] = [];
    const nonRowidIndices: number[] = [];
    const finalCols = new Array<string>(columnNames.length).fill("");
    for (let i = 0; i < columnNames.length; i++) {
      const col = columnNames[i] ?? "";
      const bareCol = bareCols[i] ?? "";
      if (rowidResults[i] === true) {
        finalCols[i] = bareCol;
        continue;
      }
      nonRowidCols.push(col);
      nonRowidIndices.push(i);
    }
    if (nonRowidCols.length === 0) return finalCols;
    if (nonRowidCols.length < columnNames.length) {
      const resolvedNonRowid = await baseValidateColumnsExist(
        adapter,
        tableName,
        nonRowidCols,
      );
      for (let j = 0; j < nonRowidIndices.length; j++) {
        const idx = nonRowidIndices[j];
        if (idx !== undefined) finalCols[idx] = resolvedNonRowid[j] ?? "";
      }
      return finalCols;
    }
    throw err;
  }
}

/**
 * Extract normalized rowid from a result row.
 */
export function extractRowId(
  row: Record<string, unknown>,
  fallbackIndex: number,
): number | string {
  const rawRowid =
    row["__mcp_internal_rowid_99__"] ??
    row["__mcp_rowid__"] ??
    row["__rowid"];
  if (typeof rawRowid === "number") {
    return rawRowid;
  }
  if (typeof rawRowid === "bigint") {
    return rawRowid > BigInt(Number.MAX_SAFE_INTEGER) ||
      rawRowid < BigInt(Number.MIN_SAFE_INTEGER)
      ? rawRowid.toString()
      : Number(rawRowid);
  }
  if (typeof rawRowid === "string") {
    return rawRowid;
  }
  return fallbackIndex;
}
