/**
 * Numeric Stats Helper Utilities
 *
 * Numeric column validation, dotted reference splitting, and cell value formatting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  splitDottedTableColumn,
  unquoteIdentifier,
} from "../../../../utils/index.js";

export { splitDottedTableColumn };
import {
  extractBareColumnName,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";

/**
 * Numeric column types for validation.
 */
export const NUMERIC_TYPES = new Set([
  "integer",
  "int",
  "int2",
  "int4",
  "int8",
  "real",
  "float",
  "double",
  "numeric",
  "num",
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
  const normalized = lower.replace(/^unsigned\s+/, "");
  if (normalized.startsWith("big int")) return true;
  return [...NUMERIC_TYPES].some(
    (nt) =>
      normalized === nt ||
      normalized.startsWith(`${nt}(`) ||
      normalized.startsWith(`${nt} `),
  );
}

async function loadNumericColumnTypeMap(
  adapter: SqliteAdapter,
  tableName: string,
  resolved: { table: string; schema: string | undefined },
): Promise<Map<string, string>> {
  const pragmaQuery = resolved.schema
    ? "SELECT name, type FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = resolved.schema
    ? [resolved.table, resolved.schema]
    : [resolved.table];

  let pragmaRows: Record<string, unknown>[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    pragmaRows = pragmaRes.rows ?? [];
  } catch {
    pragmaRows = [];
  }

  const columnMap = new Map<string, string>();
  for (const row of pragmaRows) {
    if (typeof row["name"] === "string" && typeof row["type"] === "string") {
      columnMap.set(row["name"].toLowerCase(), row["type"].toLowerCase());
    }
  }

  if (columnMap.size === 0) {
    const tableInfo = await adapter.describeTable(tableName);
    for (const c of tableInfo.columns ?? []) {
      columnMap.set(c.name.toLowerCase(), (c.type ?? "").toLowerCase());
    }
  }
  return columnMap;
}

/**
 * Validate that a column is a numeric type.
 * Returns a structured error object if not numeric, or null if validation passes.
 */
export async function validateNumericColumn(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
  allowSwappedSchema = false,
): Promise<void> {
  const resolved = await validateTableExists(
    adapter,
    tableName,
    allowSwappedSchema,
  );
  const columnMap = await loadNumericColumnTypeMap(adapter, tableName, resolved);

  const trimmedCol = columnName.trim();
  const isOuterQuoted =
    (trimmedCol.startsWith('"') && trimmedCol.endsWith('"')) ||
    (trimmedCol.startsWith("`") && trimmedCol.endsWith("`")) ||
    (trimmedCol.startsWith("[") && trimmedCol.endsWith("]"));

  const colParsed = parseTableReference(columnName);
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const parsedCol = extractBareColumnName(
    columnName,
    resolved.table,
    resolved.schema,
  ).toLowerCase();

  let colType = isOuterQuoted || colParsed.schema === ""
    ? (columnMap.get(unquotedCol) ??
      columnMap.get(parsedCol) ??
      columnMap.get(columnName.toLowerCase()))
    : (columnMap.get(parsedCol) ??
      columnMap.get(unquotedCol) ??
      columnMap.get(columnName.toLowerCase()));

  if (colType === undefined) {
    let resolvedColName: string | undefined;
    try {
      resolvedColName = await validateColumnExists(
        adapter,
        tableName,
        columnName,
        allowSwappedSchema,
      );
    } catch {
      resolvedColName = undefined;
    }
    colType =
      (resolvedColName !== undefined
        ? columnMap.get(resolvedColName.toLowerCase())
        : undefined) ?? "";
  }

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

interface DottedTableMatch {
  table: string;
  column: string;
}

async function probeDottedBoundary(
  adapter: SqliteAdapter,
  currentTable: string,
  accumulatedCol: string,
  allowSwappedSchema: boolean,
  firstTableMatch: DottedTableMatch | null,
): Promise<{
  exactMatch: DottedTableMatch | null;
  firstTableMatch: DottedTableMatch | null;
}> {
  if (!currentTable.includes(".")) {
    return { exactMatch: null, firstTableMatch };
  }
  const split = splitDottedTableColumn(currentTable);
  if (split === null) {
    return { exactMatch: null, firstTableMatch };
  }
  const nextCol =
    accumulatedCol === ""
      ? split.column
      : `${split.column}.${accumulatedCol}`;
  let updatedFirst = firstTableMatch;
  try {
    await validateTableExists(adapter, split.table, allowSwappedSchema);
    updatedFirst ??= { table: split.table, column: nextCol };
    try {
      await validateColumnExists(
        adapter,
        split.table,
        nextCol,
        allowSwappedSchema,
      );
      return {
        exactMatch: { table: split.table, column: nextCol },
        firstTableMatch: updatedFirst,
      };
    } catch {
      // Table exists, but column may include an earlier dot segment
    }
  } catch {
    // Not a valid table at this dot boundary; continue splitting left
  }
  return probeDottedBoundary(
    adapter,
    split.table,
    nextCol,
    allowSwappedSchema,
    updatedFirst,
  );
}

async function searchDottedCandidates(
  adapter: SqliteAdapter,
  candidates: readonly string[],
  allowSwappedSchema: boolean,
  index = 0,
  firstTableMatch: DottedTableMatch | null = null,
): Promise<DottedTableMatch | null> {
  const candidate = candidates[index];
  if (candidate === undefined) {
    return firstTableMatch;
  }
  const res = await probeDottedBoundary(
    adapter,
    candidate,
    "",
    allowSwappedSchema,
    firstTableMatch,
  );
  if (res.exactMatch !== null) {
    return res.exactMatch;
  }
  return searchDottedCandidates(
    adapter,
    candidates,
    allowSwappedSchema,
    index + 1,
    res.firstTableMatch,
  );
}

/**
 * Resolve a dotted `table.column` or `schema.table.column` reference against
 * existing database tables and columns (supporting tables and columns that
 * themselves contain literal dots, e.g. `dot.stats.my.col`).
 */
export async function resolveDottedTableAndColumn(
  adapter: SqliteAdapter,
  raw: string,
  allowSwappedSchema = false,
): Promise<{ table: string; column: string } | null> {
  const candidates = [raw];
  const unquoted = unquoteIdentifier(raw);
  if (unquoted !== raw) {
    candidates.push(unquoted);
  }
  return searchDottedCandidates(adapter, candidates, allowSwappedSchema);
}

/**
 * Format a cell value for output, avoiding massive buffer or JSON bloat.
 */
export function formatCellValue(val: unknown): unknown {
  if (typeof val === "number") {
    if (Number.isNaN(val)) return "NaN";
    if (!Number.isFinite(val)) return val > 0 ? "Infinity" : "-Infinity";
    return val === 0 ? 0 : val;
  }
  if (val instanceof Uint8Array) {
    // Node.js Buffer extends Uint8Array, so this covers Buffers too
    return `<Binary Data: ${val.byteLength} bytes>`;
  }
  if (typeof val === "string" && val.length > 256) {
    const endCode = val.charCodeAt(255);
    const end = endCode >= 0xd800 && endCode <= 0xdbff ? 255 : 256;
    return val.substring(0, end) + "... (truncated)";
  }
  if (typeof val === "object" && val !== null) {
    try {
      const str = JSON.stringify(val);
      if (str.length > 256) {
        const endCode = str.charCodeAt(255);
        const end = endCode >= 0xd800 && endCode <= 0xdbff ? 255 : 256;
        return str.substring(0, end) + "... (truncated)";
      }
      return val;
    } catch {
      /* ignore */
    }
  }
  return val;
}

/**
 * Format all own enumerable cell values in a query row into a plain object
 * without triggering Object.prototype setter side effects (e.g., `"__proto__"`).
 */
export function formatSafeRowCells(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const formatted: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    setSafeOwnProp(formatted, k, formatCellValue(v));
  }
  return formatted;
}
