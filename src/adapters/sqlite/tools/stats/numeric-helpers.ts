/**
 * Numeric Stats Helper Utilities
 *
 * Numeric column validation, dotted reference splitting, and cell value formatting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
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

/**
 * Validate that a column is a numeric type.
 * Returns a structured error object if not numeric, or null if validation passes.
 */
export async function validateNumericColumn(
  adapter: SqliteAdapter,
  tableName: string,
  columnName: string,
): Promise<void> {
  const resolved = await validateTableExists(adapter, tableName);
  let resolvedColName: string | undefined;
  try {
    resolvedColName = await validateColumnExists(
      adapter,
      tableName,
      columnName,
    );
  } catch {
    resolvedColName = undefined;
  }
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

  const colParsed = parseTableReference(columnName);
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const parsedCol = extractBareColumnName(
    columnName,
    resolved.table,
    resolved.schema,
  ).toLowerCase();
  const colType =
    (resolvedColName !== undefined
      ? columnMap.get(resolvedColName.toLowerCase())
      : undefined) ??
    (colParsed.schema === "" ? columnMap.get(unquotedCol) : undefined) ??
    columnMap.get(parsedCol) ??
    columnMap.get(unquotedCol) ??
    columnMap.get(columnName.toLowerCase()) ??
    "";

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

/**
 * Split a `table.column` or `schema.table.column` reference at the last
 * unquoted dot when both parts are non-empty and non-blank.
 */
export function splitDottedTableColumn(
  raw: string,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}

/**
 * Resolve a dotted `table.column` or `schema.table.column` reference against
 * existing database tables and columns (supporting tables and columns that
 * themselves contain literal dots, e.g. `dot.stats.my.col`).
 */
export async function resolveDottedTableAndColumn(
  adapter: SqliteAdapter,
  raw: string,
): Promise<{ table: string; column: string } | null> {
  const candidates = [raw];
  const unquoted = unquoteIdentifier(raw);
  if (unquoted !== raw) {
    candidates.push(unquoted);
  }
  let firstTableMatch: { table: string; column: string } | null = null;
  for (const candidate of candidates) {
    let currentTable = candidate;
    let accumulatedCol = "";
    while (currentTable.includes(".")) {
      const split = splitDottedTableColumn(currentTable);
      if (split === null) break;
      const nextCol =
        accumulatedCol === ""
          ? split.column
          : `${split.column}.${accumulatedCol}`;
      try {
        await validateTableExists(adapter, split.table);
        firstTableMatch ??= { table: split.table, column: nextCol };
        try {
          await validateColumnExists(adapter, split.table, nextCol);
          return { table: split.table, column: nextCol };
        } catch {
          // Table exists, but column may include an earlier dot segment
        }
      } catch {
        // Not a valid table at this dot boundary; continue splitting left
      }
      currentTable = split.table;
      accumulatedCol = nextCol;
    }
  }
  return firstTableMatch;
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
