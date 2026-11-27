/**
 * Stats Helper Utilities
 *
 * Shared validation functions, types, and constants for statistics tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";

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
export {
  NUMERIC_TYPES,
  isNumericType,
  validateNumericColumn,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  formatCellValue,
  formatSafeRowCells,
} from "./numeric-helpers.js";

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

export {
  unwrapStatsTupleOrMapParams,
  resolveStatWhereAliases,
} from "./stats-alias-helpers.js";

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
  allowSwappedSchema = false,
): Promise<string> {
  try {
    return await baseValidateColumnExists(adapter, tableName, columnName, allowSwappedSchema);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName, allowSwappedSchema);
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
  allowSwappedSchema = false,
): Promise<string[]> {
  try {
    return await baseValidateColumnsExist(adapter, tableName, columnNames, allowSwappedSchema);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName, allowSwappedSchema);
    const bareCols = columnNames.map((col) =>
      extractBareColumnName(col, resolved.table, resolved.schema),
    );
    const rowidResults = await Promise.all(
      bareCols.map((bareCol) =>
        ROWID_ALIASES.has(bareCol.toLowerCase())
          ? hasImplicitRowid(adapter, tableName, resolved, bareCol)
          : Promise.resolve(false),
      ),
    );
    const nonRowidCols: string[] = [];
    const nonRowidIndices: number[] = [];
    const finalCols = new Array<string>(columnNames.length).fill("");
    for (let i = 0; i < columnNames.length; i++) {
      if (rowidResults[i] === true) {
        finalCols[i] = bareCols[i] ?? "";
        continue;
      }
      nonRowidCols.push(columnNames[i] ?? "");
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
        allowSwappedSchema,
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
  allowSwappedSchema = false,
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
        allowSwappedSchema,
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

