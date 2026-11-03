import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../../../sqlite/tools/core/convenience.js";
import {
  coerceEnumValues,
  coerceNumber,
  validateColumnInTable,
  validateWindowTableExists,
} from "./table-column-validation.js";
import {
  resolveSelectColumns,
  validateOrderByColumns,
  validatePartitionByColumns,
} from "./clause-validation.js";

export {
  coerceNumber,
  coerceEnumValues,
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
};

/**
 * Sanitize a PARTITION BY expression by validating each column reference.
 * Only allows comma-separated column names (no expressions).
 */
export function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
): string {
  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);

  const sanitized: string[] = [];
  for (const col of columns) {
    if (resolvedTableName !== undefined) {
      sanitized.push(quoteTableColumn(col, resolvedTableName));
      continue;
    }
    const isQuoted = /^["`[].*["`\]]$/.test(col);
    if (isQuoted) {
      sanitized.push(quoteSingleIdentifier(unquoteIdentifier(col)));
    } else {
      const colName = col.replace(/^["`[]|["`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
        }
        sanitized.push(segments.map((s) => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join("."));
      } else {
        quoteIdentifier(colName);
        sanitized.push(quoteIdentifier(colName));
      }
    }
  }
  return sanitized.join(", ");
}

/**
 * Sanitize an ORDER BY expression by validating each column reference.
 * Preserves ASC/DESC and NULLS FIRST/LAST direction keywords.
 */
export function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
): string {
  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const colToken = tokens[0];
    if (!colToken) continue;

    let sanitizedColName: string;
    if (resolvedTableName !== undefined) {
      sanitizedColName = quoteTableColumn(colToken, resolvedTableName);
    } else if (/^["`[].*["`\]]$/.test(colToken)) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colToken));
    } else {
      const colName = colToken.replace(/^["`[]|["`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
        }
        sanitizedColName = segments.map((s) => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join(".");
      } else {
        quoteIdentifier(colName);
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    const keywords: string[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i]?.toUpperCase();
      if (token && ["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
        keywords.push(token);
      }
    }

    if (keywords.length > 0) {
      sanitized.push(`${sanitizedColName} ${keywords.join(" ")}`);
    } else {
      sanitized.push(sanitizedColName);
    }
  }
  return sanitized.join(", ");
}

/**
 * Validate that a default value is a safe SQL literal (numeric or quoted string).
 * Rejects expressions, function calls, subqueries, and injection payloads.
 */
export function validateDefaultValue(value: string): void {
  // Allow numeric literals (integers and decimals, optionally negative)
  if (/^-?\d+(\.\d+)?$/.test(value)) return;

  // Allow single-quoted string literals (supports '' for escaped quotes)
  if (/^'(?:[^']|'')*'$/.test(value)) return;

  // Allow NULL, TRUE, FALSE keywords
  if (/^(NULL|TRUE|FALSE)$/i.test(value)) return;

  throw new ValidationError(
    `Invalid default value: '${value}'. Only numeric literals, single-quoted strings, or NULL/TRUE/FALSE are permitted.`,
    "NATIVE_WINDOW_INVALID_DEFAULT",
  );
}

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
 */
export async function validateNumericColumn(
  adapter: NativeSqliteAdapter,
  tableNameRef: string,
  columnName: string,
): Promise<void> {
  const tableCheck = await validateWindowTableExists(adapter, tableNameRef);
  let resolvedColName: string | undefined;
  try {
    resolvedColName = await validateColumnInTable(
      adapter,
      tableNameRef,
      columnName,
    );
  } catch {
    resolvedColName = undefined;
  }

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name, type FROM pragma_table_xinfo(?, ?)`,
      [tableCheck.table, tableCheck.schema ?? null],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name, type FROM pragma_table_xinfo(?)`,
        [tableCheck.table],
      );
    } catch {
      // Ignore
    }
  }
  const columnMap = new Map(
    (tableInfo?.rows ?? []).map((c) => [
      rowString(c, "name").toLowerCase(),
      rowString(c, "type").toLowerCase(),
    ]),
  );
  if (columnMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableNameRef);
      for (const c of desc.columns ?? []) {
        columnMap.set(c.name.toLowerCase(), (c.type ?? "").toLowerCase());
      }
    } catch {
      // Ignore
    }
  }
  const colParsed = parseTableReference(columnName);
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const prefix = `${tableCheck.table.toLowerCase()}.`;
  const parsedCol =
    unquotedCol.startsWith(prefix) && unquotedCol.length > prefix.length
      ? unquoteIdentifier(unquotedCol.slice(prefix.length))
      : colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
        ? colParsed.table.toLowerCase()
        : unquotedCol;
  const colType =
    (resolvedColName !== undefined
      ? columnMap.get(resolvedColName.toLowerCase())
      : undefined) ??
    columnMap.get(columnName.toLowerCase()) ??
    columnMap.get(unquotedCol) ??
    columnMap.get(parsedCol) ??
    "";

  if (!isNumericType(colType)) {
    throw new ValidationError(
      `Column '${columnName}' in table '${tableNameRef}' is not numeric (type: ${colType || "unknown"}). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: columnName,
          table: tableNameRef,
        },
      },
    );
  }
}

export function pickSafeWindowAlias(
  baseAlias: string,
  projectedColumns?: string[],
): string {
  const usedLower = new Set(
    (projectedColumns ?? []).map((c) => c.toLowerCase()),
  );
  let candidate = baseAlias;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseAlias}${String(suffix++)}`;
  }
  return candidate;
}
