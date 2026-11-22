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

import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";

export function unwrapStatsTupleOrMapParams(
  params: unknown,
  methodName: string,
): unknown {
  const isSetVal = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  const isMapVal = (v: unknown): v is Map<unknown, unknown> =>
    v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
  if (isMapVal(params)) {
    return Object.fromEntries(params.entries());
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetVal(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params) && "table" in params) {
    const tblVal = params["table"];
    const restKeys = Object.keys(params).filter((k) => k !== "table");
    if (restKeys.length === 0) {
      if (Array.isArray(tblVal)) tupleArr = tblVal;
      else if (isSetVal(tblVal)) tupleArr = Array.from(tblVal);
      else if (isMapVal(tblVal)) return Object.fromEntries(tblVal.entries());
    } else if (isMapVal(tblVal)) {
      const rest: Record<string, unknown> = { ...params };
      delete rest["table"];
      return { ...Object.fromEntries(tblVal.entries()), ...rest };
    } else if (Array.isArray(tblVal) || isSetVal(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (arr.length >= 3 || (arr.length === 2 && !arr.every((x) => typeof x === "string"))) {
        const unwrapped = unwrapStatsTupleOrMapParams(arr, methodName);
        if (isRecord(unwrapped)) {
          const rest: Record<string, unknown> = { ...params };
          delete rest["table"];
          return { ...unwrapped, ...rest };
        }
      }
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) return Object.fromEntries(single.entries());
    if (Array.isArray(single) || isSetVal(single)) {
      return unwrapStatsTupleOrMapParams(single, methodName);
    }
    if (isRecord(single)) {
      return single;
    }
    return { table: single };
  }
  return normalizeParams(methodName, tupleArr, "stats");
}

export function resolveStatWhereAliases(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const obj: Record<string, unknown> = { ...raw };
  const isSetVal = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  const unpackedTbl = isSetVal(obj["table"])
    ? Array.from(obj["table"])
    : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    obj["schema"] = unpackedTbl[0];
    obj["table"] = unpackedTbl[1];
  }
  for (const k of [
    "table",
    "tableName",
    "column",
    "columnName",
    "valueColumn",
    "column1",
    "column2",
    "col1",
    "col2",
    "xColumn",
    "yColumn",
    "groupBy",
    "groupByColumn",
    "stat",
    "statistic",
    "orderBy",
    "orderDirection",
    "direction",
    "n",
    "limit",
    "buckets",
    "schema",
    "database",
    "db",
    "alias",
    "distinct",
    "whereClause",
  ] as const) {
    const val = isSetVal(obj[k]) ? Array.from(obj[k]) : obj[k];
    if (Array.isArray(val) && val.length === 1) {
      obj[k] = val[0];
    }
    if (
      (k === "schema" || k === "database" || k === "db" || k === "alias") &&
      typeof obj[k] === "string" &&
      unquoteIdentifier(obj[k].trim()).trim() === ""
    ) {
      obj[k] = undefined;
    }
  }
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
  allowSwappedSchema = true,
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
  allowSwappedSchema = true,
): Promise<string[]> {
  try {
    return await baseValidateColumnsExist(adapter, tableName, columnNames, allowSwappedSchema);
  } catch (err: unknown) {
    const resolved = await validateTableExists(adapter, tableName, allowSwappedSchema);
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
  allowSwappedSchema = true,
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

