/**
 * Stats Helper Utilities
 *
 * Shared validation functions, types, and constants for statistics tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";

import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { normalizeConvenienceConditions } from "../core/convenience.js";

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

// Re-export validateTableExists and wrap column validation to support implicit rowid aliases on rowid tables
import {
  validateColumnExists as baseValidateColumnExists,
  validateColumnsExist as baseValidateColumnsExist,
  validateTableExists,
} from "../column-validation.js";
export { validateTableExists };

const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

export function extractBareColumnName(
  columnName: string,
  resolvedTable: string,
  resolvedSchema?: string | null,
): string {
  const rawUnquoted = unquoteIdentifier(columnName);
  const tablePrefix = `${resolvedTable.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema ? `${resolvedSchema.toLowerCase()}.${tablePrefix}` : "";
  if (schemaTablePrefix !== "" && rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) && rawUnquoted.length > schemaTablePrefix.length) {
    return unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length));
  }
  if (
    rawUnquoted.toLowerCase().startsWith(tablePrefix) &&
    rawUnquoted.length > tablePrefix.length
  ) {
    return unquoteIdentifier(rawUnquoted.slice(tablePrefix.length));
  }
  const colParsed = parseTableReference(columnName);
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.schema.toLowerCase() === resolvedTable.toLowerCase()) {
      return unquoteIdentifier(colParsed.table);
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
        return unquoteIdentifier(innerUnquoted.slice(tablePrefix.length));
      }
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTable.toLowerCase() &&
        innerParsed.table !== ""
      ) {
        return unquoteIdentifier(innerParsed.table);
      }
    }
  }
  return rawUnquoted;
}

export function quoteTableColumn(
  columnName: string,
  resolvedTable: string,
): string {
  return quoteSingleIdentifier(
    extractBareColumnName(columnName, resolvedTable),
  );
}

import { isRecord } from "../../../../utils/type-guards.js";

export function resolveStatWhereAliases(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const obj: Record<string, unknown> = { ...raw };
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["condition"];
  }
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["filter"];
  }
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  const rawWhereObj =
    typeof obj["whereClause"] === "object" && obj["whereClause"] !== null
      ? obj["whereClause"]
      : undefined;
  if (rawWhereObj !== undefined) {
    delete obj["whereClause"];
  }
  if (
    typeof obj["conditions"] === "string" &&
    obj["whereClause"] === undefined
  ) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        delete obj["conditions"];
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      delete obj["conditions"];
    }
  }
  if (rawWhereObj !== undefined) {
    obj["conditions"] = rawWhereObj;
  }
  const schemaCandidate =
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"];
  if (
    typeof schemaCandidate === "string" &&
    schemaCandidate.trim() !== "" &&
    typeof obj["table"] === "string" &&
    obj["table"].trim() !== ""
  ) {
    const cleanSchemaForTbl = unquoteIdentifier(schemaCandidate.trim());
    const schemaPartForTbl = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaForTbl)
      ? cleanSchemaForTbl
      : quoteSingleIdentifier(cleanSchemaForTbl);
    const rawTblForSchema = obj["table"].trim();
    const parsedTbl = parseTableReference(rawTblForSchema);
    if (
      parsedTbl.schema !== undefined &&
      parsedTbl.schema !== "" &&
      parsedTbl.schema.toLowerCase() !== cleanSchemaForTbl.toLowerCase()
    ) {
      obj["table"] = `${schemaPartForTbl}.${quoteSingleIdentifier(unquoteIdentifier(rawTblForSchema))}`;
    }
    if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
      const cleanSchema = unquoteIdentifier(schemaCandidate.trim());
      const schemaPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema)
        ? cleanSchema
        : quoteSingleIdentifier(cleanSchema);
      const rawTbl = rawTblForSchema;
      const tblPart = rawTbl.startsWith(".")
        ? quoteSingleIdentifier(unquoteIdentifier(rawTbl))
        : rawTbl;
      obj["table"] = `${schemaPart}.${tblPart}`;
    }
  }
  return obj;
}

async function hasImplicitRowid(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolved: { schema: string; table: string },
  rowidCol: string,
): Promise<boolean> {
  const safeTable = formatStatTable(rawTableInput, resolved);
  const safeCol = ROWID_ALIASES.has(rowidCol.toLowerCase())
    ? rowidCol.toLowerCase()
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
    const bareCol = extractBareColumnName(
      columnName,
      resolved.table,
      resolved.schema,
    );
    if (
      ROWID_ALIASES.has(bareCol.toLowerCase()) &&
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
    const nonRowidCols: string[] = [];
    const nonRowidIndices: number[] = [];
    const finalCols = new Array<string>(columnNames.length).fill("");
    for (let i = 0; i < columnNames.length; i++) {
      const col = columnNames[i] ?? "";
      const bareCol = extractBareColumnName(
        col,
        resolved.table,
        resolved.schema,
      );
      if (
        ROWID_ALIASES.has(bareCol.toLowerCase()) &&
        (await hasImplicitRowid(adapter, tableName, resolved, bareCol))
      ) {
        finalCols[i] = bareCol;
        continue;
      }
      nonRowidCols.push(col);
      nonRowidIndices.push(i);
    }
    if (nonRowidCols.length === 0) {
      return finalCols;
    }
    if (nonRowidCols.length < columnNames.length) {
      const resolvedNonRowid = await baseValidateColumnsExist(
        adapter,
        tableName,
        nonRowidCols,
      );
      for (let j = 0; j < nonRowidIndices.length; j++) {
        const idx = nonRowidIndices[j];
        if (idx !== undefined) {
          finalCols[idx] = resolvedNonRowid[j] ?? "";
        }
      }
      return finalCols;
    }
    throw err;
  }
}

/**
 * Format a resolved table reference, preserving explicit schema qualification
 * (e.g. main.table when shadowed by temp.table).
 */
export function formatStatTable(
  rawTableInput: string,
  tableCheck: { schema: string; table: string },
): string {
  const parsedInput = parseTableReference(rawTableInput);
  const effSchema = parsedInput.schema ?? parseTableReference(parsedInput.table).schema;
  const hasExplicitSchema =
    effSchema !== undefined &&
    effSchema !== "" &&
    effSchema.toLowerCase() === tableCheck.schema.toLowerCase();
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
 * Validate condition columns, normalize dotted/qualified column references,
 * and build a combined WHERE clause for stats tools.
 */
export async function buildStatWhereClause(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  input: {
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
  },
): Promise<{ whereSql: string; whereParams: unknown[] }> {
  const clauses: string[] = [];
  const whereParams: unknown[] = [];
  if (input.conditions && input.conditions.length > 0) {
    const nonExprCols = input.conditions
      .filter((c) => !c.isExpression)
      .map((c) => c.column);
    let resolvedCondCols: string[] = [];
    if (nonExprCols.length > 0) {
      resolvedCondCols = await validateColumnsExist(
        adapter,
        rawTableInput,
        nonExprCols,
      );
    }
    let resolvedIdx = 0;
    const normalizedConditions = input.conditions.map((c) => {
      if (c.isExpression) return c;
      const resolvedCol = resolvedCondCols[resolvedIdx++];
      if (resolvedCol !== undefined && resolvedCol !== "") {
        if (ROWID_ALIASES.has(resolvedCol.toLowerCase())) {
          return {
            ...c,
            column: resolvedCol.toLowerCase(),
            isExpression: true,
          };
        }
        return { ...c, column: quoteSingleIdentifier(resolvedCol) };
      }
      return normalizeConvenienceConditions([c], resolvedTableName)[0] ?? c;
    });
    const { sql: condSql, params: condParams } =
      buildWhereClause(normalizedConditions);
    if (condSql !== "") {
      clauses.push(condSql);
      whereParams.push(...condParams);
    }
  }
  const rawWhere = getWhereClause(input);
  if (rawWhere && rawWhere.trim() !== "") {
    const { sql: rawSql } = buildWhereClause(undefined, rawWhere);
    if (rawSql !== "") {
      clauses.push(rawSql);
    }
  }
  const whereSql =
    clauses.length > 1
      ? clauses.map((c) => `(${c})`).join(" AND ")
      : (clauses[0] ?? "");
  return { whereSql, whereParams };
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

// =============================================================================
// Input Schemas
// =============================================================================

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
 * Format a cell value for output, avoiding massive buffer or JSON bloat.
 */
export function formatCellValue(val: unknown): unknown {
  if (typeof val === 'number') {
    if (Number.isNaN(val)) return "NaN";
    if (!Number.isFinite(val)) return val > 0 ? "Infinity" : "-Infinity";
    return val === 0 ? 0 : val;
  }
  if (val instanceof Uint8Array) {
    // Node.js Buffer extends Uint8Array, so this covers Buffers too
    return `<Binary Data: ${val.byteLength} bytes>`;
  }
  if (typeof val === 'string' && val.length > 256) {
    const endCode = val.charCodeAt(255);
    const end = endCode >= 0xd800 && endCode <= 0xdbff ? 255 : 256;
    return val.substring(0, end) + '... (truncated)';
  }
  if (typeof val === 'object' && val !== null) {
    try {
      const str = JSON.stringify(val);
      if (str.length > 256) {
        const endCode = str.charCodeAt(255);
        const end = endCode >= 0xd800 && endCode <= 0xdbff ? 255 : 256;
        return str.substring(0, end) + '... (truncated)';
      }
      return val;
    } catch {
      /* ignore */
    }
  }
  return val;
}
