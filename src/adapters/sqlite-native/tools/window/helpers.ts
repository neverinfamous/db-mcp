import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";


/**
 * Coerce string-typed numbers to actual numbers.
 * Returns the original string for non-numeric strings so Zod validation fails.
 */
export const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

/**
 * Create a coercer for optional enum params.
 * Returns the original value for any value NOT in the allowed set,
 * ensuring Zod validation fails correctly and produces a structured error
 * instead of silently falling back to defaults.
 */
export const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown =>
    typeof val === "string"
      ? allowed.includes(val.toLowerCase()) ? val.toLowerCase() : val
      : val;

/**
 * Validate table exists in database (format + existence check)
 */
export async function validateWindowTableExists(
  adapter: NativeSqliteAdapter,
  table: string,
): Promise<{ schema?: string; table: string }> {
  const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
  const unquoted = unquoteIdentifier(table);

  // Check pragma_table_list first for exact table name match (handles tables with dots like "dot.test")
  try {
    const listCheck = await adapter.executeReadQuery(
      `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?))`,
      [table, unquoted]
    );
    if (listCheck.rows !== undefined && listCheck.rows.length > 0) {
      const firstRow = listCheck.rows[0];
      if (typeof firstRow === "object" && firstRow !== null) {
        const rawSchema = "schema" in firstRow ? firstRow["schema"] : undefined;
        const rawName = "name" in firstRow ? firstRow["name"] : undefined;
        const schemaName = typeof rawSchema === "string" && rawSchema.length > 0 ? rawSchema : undefined;
        const tableName = typeof rawName === "string" && rawName.length > 0 ? rawName : unquoted;
        return schemaName !== undefined ? { schema: schemaName, table: tableName } : { table: tableName };
      }
    }
  } catch {
    // pragma_table_list may not exist on older SQLite versions
  }

  const { schema, table: tableName } = parseTableReference(table);
  // Use quoteIdentifier to validate length and basic safety
  quoteIdentifier(tableName);
  if (schema) quoteIdentifier(schema);

  let result: { rows?: unknown[] } | undefined;
  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_info(?, ?) LIMIT 1`,
      [tableName, schema ?? null]
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot parsed as schema.table)
  }
  if (result?.rows && result.rows.length > 0) {
    return schema ? { schema, table: tableName } : { table: tableName };
  }

  // Fallback: check if table contains literal dots or unquoted lookup in pragma_table_info
  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_info(?) LIMIT 1`,
      [unquoted]
    );
    if (result?.rows && result.rows.length > 0) {
      return { table: unquoted };
    }
  } catch {
    // Ignore error
  }

  // Fallback: check sqlite_master
  const checkMaster = await adapter.executeReadQuery(
    `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) LIMIT 1`,
    [tableName, unquoted]
  );
  const firstRow = checkMaster.rows?.[0];
  if (firstRow) {
    return { table: String(firstRow["name"]) };
  }

  throw new ResourceNotFoundError(
    `Table '${table}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: table,
    },
  );
}

/**
 * Validate column exists in table
 */
export async function validateColumnInTable(
  adapter: NativeSqliteAdapter,
  table: string,
  column: string,
): Promise<void> {
  const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
  const { schema, table: tableName } = parseTableReference(table);
  const unquotedTable = unquoteIdentifier(table);
  const unquotedCol = unquoteIdentifier(column);
  const colNameToCheck = parseTableReference(column).table;
  // Use quoteIdentifier to validate length and basic safety
  quoteIdentifier(unquotedCol);

  let tableInfo: { rows?: unknown[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_info(?, ?) WHERE name COLLATE NOCASE = ? OR name COLLATE NOCASE = ? OR name COLLATE NOCASE = ?`,
      [tableName, schema ?? null, column, unquotedCol, colNameToCheck]
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name FROM pragma_table_info(?) WHERE name COLLATE NOCASE = ? OR name COLLATE NOCASE = ? OR name COLLATE NOCASE = ?`,
        [unquotedTable, column, unquotedCol, colNameToCheck]
      );
    } catch {
      // Ignore
    }
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    throw new ResourceNotFoundError(
      `Column '${column}' not found in table '${table}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion:
          "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: column,
      },
    );
  }
}

/**
 * Validate that column names referenced in an ORDER BY clause exist in the table.
 * Handles multi-column ordering (comma-separated), directional keywords (ASC/DESC),
 * and gracefully skips expression-like tokens (containing parens, dots, etc.).
 */
export async function validateOrderByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  orderBy: string,
): Promise<void> {
  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  let validColumnCount = 0;
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const firstToken = tokens[0];
    if (!firstToken) continue;
    validColumnCount++;
    const isQuoted = /^["`[].*["`\]]$/.test(firstToken);
    const colName = firstToken.replace(/^["`[]|["`\]]$/g, "");
    // Reject expression-like tokens instead of skipping them (CWE-89 remediation)
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }
    
    // Validate additional tokens
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i]?.toUpperCase();
      if (!token) continue;
      if (!["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
        throw new ValidationError(
          `Invalid ORDER BY expression: unrecognized token '${token}'. Only ASC, DESC, NULLS FIRST, and NULLS LAST are permitted after the column name.`,
          "NATIVE_WINDOW_INVALID_ORDERBY",
        );
      }
    }

    // Allow dotted references (table.column) by validating each segment UNLESS it was quoted
    if (!isQuoted && colName.includes(".")) {
      for (const segment of colName.split(".")) {
        quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
      }
      continue;
    }
    await validateColumnInTable(adapter, table, firstToken);
  }
  
  if (validColumnCount === 0) {
    throw new ValidationError(
      "ORDER BY clause must contain at least one valid column",
      "INVALID_INPUT"
    );
  }
}

/**
 * Validate that column names referenced in a PARTITION BY clause exist in the table.
 */
export async function validatePartitionByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  partitionBy: string,
): Promise<void> {
  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);
  
  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT"
    );
  }

  for (const col of columns) {
    const isQuoted = /^["`[].*["`\]]$/.test(col);
    const colName = col.replace(/^["`[]|["`\]]$/g, "");
    
    // Reject expression-like tokens (CWE-89 remediation parity with validateOrderByColumns)
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid PARTITION BY expression: '${colName}' contains disallowed characters. Only column names are permitted.`,
        "NATIVE_WINDOW_INVALID_PARTITIONBY",
      );
    }

    if (!isQuoted && colName.includes(".")) {
      const segments = colName.split(".");
      for (const segment of segments) {
        quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
      }
      continue;
    }
    await validateColumnInTable(adapter, table, col);
  }
}

/**
 * Helper to format column selection and omit long content columns by default
 */
export async function resolveSelectColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: string[] | undefined,
  rankCol?: string,
): Promise<{ columnList: string; hint?: string }> {
  if (selectColumns && selectColumns.length > 0) {
    // Use canonical sanitization instead of manual quoting (CWE-89 remediation)
    return {
      columnList: selectColumns
        .map((c) => {
          if (c === "*") return "*";
          if (/^["`[].*["`\]]$/.test(c)) {
            return quoteSingleIdentifier(unquoteIdentifier(c));
          }
          return quoteIdentifier(c);
        })
        .join(", "),
    };
  }

  const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
  const { schema, table: tableName } = parseTableReference(table);
  const unquotedTable = unquoteIdentifier(table);

  // PRAGMA arguments need string values, not double-quoted identifiers
  // validateIdentifier already confirmed table is safe
  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_info(?, ?)`,
      [tableName, schema ?? null]
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT * FROM pragma_table_info(?)`,
        [unquotedTable]
      );
    } catch {
      // Ignore
    }
  }

  const TEXT_TYPES = new Set([
    "text",
    "blob",
    "clob",
    "varchar",
    "nvarchar",
    "char",
    "json",
    "jsonb",
  ]);
  const LONG_CONTENT_PATTERNS = [
    "description",
    "body",
    "bio",
    "content",
    "notes",
    "summary",
    "comment",
    "details",
    "html",
    "markdown",
    "text",
    "message",
    "payload",
    "raw",
    "data",
    "log",
    "blob",
    "doc",
    "json",
    "jsonb",
    "embedding",
    "vector"
  ];

  const excluded: string[] = [];
  const included: string[] = [];

  for (const c of tableInfo?.rows ?? []) {
    const colName = rowString(c, "name");
    const colType = rowString(c, "type").toLowerCase();
    const nameLower = colName.toLowerCase();

    const isText = [...TEXT_TYPES].some(
      (t) => colType === t || colType.startsWith(t),
    );
    const isRankCol = rankCol ? nameLower === rankCol.toLowerCase() : false;
    const isLongContent = LONG_CONTENT_PATTERNS.some(
      (p) =>
        nameLower === p ||
        nameLower.endsWith(`_${p}`) ||
        nameLower.startsWith(`${p}_`),
    );

    if (isText && !isRankCol && isLongContent) {
      excluded.push(colName);
    } else {
      included.push(colName);
    }
  }

  if (included.length > 10) {
    throw new ValidationError(
      `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
      "INVALID_INPUT",
    );
  }

  if (excluded.length > 0) {
    if (included.length === 0) {
      throw new ValidationError(
        `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
        "INVALID_INPUT"
      );
    }
    return {
      columnList: included.map((c) => quoteIdentifier(c)).join(", "),
      hint: `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`,
    };
  }

  return { columnList: "*" };
}

/**
 * Sanitize a PARTITION BY expression by validating each column reference.
 * Only allows comma-separated column names (no expressions).
 */
export function sanitizePartitionBy(partitionBy: string): string {
  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);
  
  const sanitized: string[] = [];
  for (const col of columns) {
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
        sanitized.push(segments.map(s => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join("."));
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
 * Preserves ASC/DESC direction keywords.
 */
export function sanitizeOrderByExpr(orderBy: string): string {
  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const colToken = tokens[0];
    if (!colToken) continue;
    const isQuoted = /^["`[].*["`\]]$/.test(colToken);
    
    let sanitizedColName: string;
    if (isQuoted) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colToken));
    } else {
      const colName = colToken.replace(/^["`[]|["`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
        }
        sanitizedColName = segments.map(s => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join(".");
      } else {
        quoteIdentifier(colName);
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    const keywords = [];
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
  'integer',
  'int',
  'real',
  'float',
  'double',
  'numeric',
  'decimal',
  'number',
  'smallint',
  'bigint',
  'tinyint',
  'mediumint',
]);

/**
 * Check if a column type string matches a known numeric type.
 */
export function isNumericType(typeStr: string): boolean {
  const lower = typeStr.toLowerCase();
  if (lower === "" || lower === "any") return true;
  return [...NUMERIC_TYPES].some((nt) => lower === nt || lower.startsWith(nt));
}

/**
 * Validate that a column is a numeric type.
 */



/**
 * Validate that a column is a numeric type.
 */
export async function validateNumericColumn(
  adapter: NativeSqliteAdapter,
  tableNameRef: string,
  columnName: string,
): Promise<void> {
  const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
  const { schema, table: tableName } = parseTableReference(tableNameRef);
  const unquotedTable = unquoteIdentifier(tableNameRef);

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_info(?, ?)`,
      [tableName, schema ?? null]
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT * FROM pragma_table_info(?)`,
        [unquotedTable]
      );
    } catch {
      // Ignore
    }
  }
  const columnMap = new Map(
    (tableInfo?.rows ?? []).map((c) => [
      rowString(c, 'name').toLowerCase(),
      rowString(c, 'type').toLowerCase(),
    ]),
  );
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const parsedCol = parseTableReference(columnName).table.toLowerCase();
  const colType = columnMap.get(columnName.toLowerCase()) ?? columnMap.get(unquotedCol) ?? columnMap.get(parsedCol) ?? '';

  if (!isNumericType(colType)) {
    throw new ValidationError(
      `Column '${columnName}' in table '${tableNameRef}' is not numeric (type: ${colType || 'unknown'}). This operation requires a numeric column.`,
      'INVALID_INPUT',
      {
        suggestion:
          'Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.',
      }
    );
  }
}
