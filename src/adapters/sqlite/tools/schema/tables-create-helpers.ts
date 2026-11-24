/**
 * Column DDL and Table Constraint Builders for Create Table
 */

import { types } from "node:util";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { CreateTableInput } from "../../schemas/schema.js";
import {
  validateColumnType,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  createNullProtoRecord,
  isArrayBuffer,
} from "../../../../utils/type-guards.js";
import { validateQuery } from "../../../query-validation.js";
import {
  getDatabaseSchemas,
  isEntirelyQuotedIdentifier,
  stripRedundantColumnQualifier,
} from "./system-filters.js";
import {
  validateParenthesizedDdlExpression,
  findMatchingClosingParen,
  unwrapOuterConstraintKeyword,
} from "./tables-ddl-helpers.js";

export type { CreateTableInput };

async function formatStringColumnDefault(
  adapter: SqliteAdapter,
  colName: string,
  defaultValue: string,
): Promise<string> {
  if (defaultValue.includes("\x00")) {
    throw new ValidationError(`Invalid defaultValue for column '${colName}': cannot contain null bytes`);
  }
  const trimmedDefault = defaultValue.trim();
  const normalized = trimmedDefault.toUpperCase();
  const isSqlExpression =
    normalized === "DATETIME('NOW')" ||
    normalized === "(DATETIME('NOW'))" ||
    /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL)$/.test(normalized);

  if (isSqlExpression) {
    return normalized.startsWith("(") ? trimmedDefault : `(${trimmedDefault})`;
  }
  if (normalized.startsWith("(") && normalized.endsWith(")")) {
    const unquotedDefault = trimmedDefault.replace(
      /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
      " ",
    );
    if (/\bSELECT\b/i.test(unquotedDefault)) {
      throw new ValidationError(`Invalid defaultValue for column '${colName}': subqueries are not allowed in DEFAULT expressions`);
    }
    const closeIdx = findMatchingClosingParen(trimmedDefault, 0);
    const candidateExpr = closeIdx === trimmedDefault.length - 1 ? trimmedDefault : `(${trimmedDefault})`;
    try {
      validateQuery(`SELECT 1 WHERE ${candidateExpr}`, true);
      await adapter.executeReadQuery(`EXPLAIN SELECT 1 WHERE ${candidateExpr}`);
      return candidateExpr;
    } catch {
      return `'${defaultValue.replace(/'/g, "''")}'`;
    }
  }
  return `'${defaultValue.replace(/'/g, "''")}'`;
}

function normalizeCollectionDefault(defaultValue: unknown): unknown {
  if (types.isSet(defaultValue)) {
    return Array.from(defaultValue);
  }
  if (types.isMap(defaultValue)) {
    const mapped = createNullProtoRecord();
    for (const [k, v] of defaultValue) {
      if (typeof k !== "symbol") {
        mapped[String(k)] = v;
      }
    }
    return mapped;
  }
  return defaultValue;
}

function formatObjectColumnDefault(
  colName: string,
  defaultValue: unknown,
): string {
  if (ArrayBuffer.isView(defaultValue)) {
    const view = defaultValue;
    return `X'${Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("hex").toUpperCase()}'`;
  }
  if (isArrayBuffer(defaultValue)) {
    return `X'${Buffer.from(defaultValue).toString("hex").toUpperCase()}'`;
  }
  if (defaultValue instanceof Date || Object.prototype.toString.call(defaultValue) === "[object Date]") {
    const time = Date.prototype.getTime.call(defaultValue);
    if (isNaN(time)) {
      throw new ValidationError(`Invalid Date provided for defaultValue of column '${colName}'`);
    }
    return `'${new Date(time).toISOString()}'`;
  }

  if (
    defaultValue instanceof RegExp ||
    defaultValue instanceof Error ||
    defaultValue instanceof URL ||
    Object.prototype.toString.call(defaultValue) === "[object RegExp]" ||
    Object.prototype.toString.call(defaultValue) === "[object Error]"
  ) {
    throw new ValidationError(
      `Invalid defaultValue for column '${colName}': unsupported object type`,
    );
  }

  const toSerialize = normalizeCollectionDefault(defaultValue);
  let jsonStr: string | undefined;
  try {
    jsonStr = JSON.stringify(toSerialize);
  } catch (err: unknown) {
    throw new ValidationError(
      `Invalid defaultValue for column '${colName}': ${err instanceof Error ? err.message : "cannot serialize value"}`,
    );
  }
  if (jsonStr === undefined || jsonStr.includes("\x00")) {
    throw new ValidationError(`Invalid defaultValue for column '${colName}': cannot serialize value or contains null bytes`);
  }
  return `'${jsonStr.replace(/'/g, "''")}'`;
}

async function formatColumnDefaultValue(
  adapter: SqliteAdapter,
  colName: string,
  defaultValue: unknown,
): Promise<string> {
  if (typeof defaultValue === "string") {
    return formatStringColumnDefault(adapter, colName, defaultValue);
  }
  if (typeof defaultValue === "number") {
    if (!Number.isFinite(defaultValue)) {
      throw new ValidationError(`Invalid numeric defaultValue '${String(defaultValue)}' for column '${colName}': value must be a finite number`);
    }
    return String(defaultValue);
  }
  if (typeof defaultValue === "bigint") {
    if (defaultValue < -9223372036854775808n || defaultValue > 9223372036854775807n) {
      throw new ValidationError(`Invalid BigInt defaultValue for column '${colName}': value exceeds 64-bit signed integer range`);
    }
    return String(defaultValue);
  }
  if (typeof defaultValue === "boolean") return String(defaultValue);
  if (defaultValue === null) return "NULL";
  return formatObjectColumnDefault(colName, defaultValue);
}

async function buildSingleColumnDefinition(
  adapter: SqliteAdapter,
  input: CreateTableInput,
  col: CreateTableInput["columns"][number],
): Promise<{ def: string; isColPk: boolean }> {
  const rawColName = unquoteIdentifier(col.name);
  let safeColName: string;
  try {
    safeColName = quoteSingleIdentifier(rawColName);
  } catch (error: unknown) {
    throw new ValidationError(`Invalid column name '${col.name}': ${error instanceof Error ? error.message : String(error)}`);
  }

  let safeType: string;
  try {
    safeType = validateColumnType(col.type);
  } catch (error: unknown) {
    throw new ValidationError(`Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`);
  }

  const hasInlinePk = /\bPRIMARY\s+KEY\b/i.test(safeType);
  const hasInlineAutoInc = /\bAUTOINCREMENT\b/i.test(safeType);
  const hasInlineUnique = /\bUNIQUE\b/i.test(safeType);
  const hasInlineNotNull = /\bNOT\s+NULL\b/i.test(safeType);
  const baseType = safeType.replace(/\b(?:PRIMARY\s+KEY|AUTOINCREMENT|UNIQUE|NOT\s+NULL)\b/gi, " ").trim();

  const isColPk = (col.primaryKey ?? false) || hasInlinePk;
  const isColAutoInc = (col.autoIncrement ?? false) || hasInlineAutoInc;

  if (isColAutoInc) {
    if (input.withoutRowid) {
      throw new ValidationError(`AUTOINCREMENT is not allowed on WITHOUT ROWID tables (column '${col.name}')`);
    }
    if (!isColPk) {
      throw new ValidationError(`AUTOINCREMENT requires PRIMARY KEY for column '${col.name}'`);
    }
    if (baseType.toUpperCase() !== "INTEGER") {
      throw new ValidationError(`AUTOINCREMENT requires INTEGER type for column '${col.name}'`);
    }
  }

  if (input.strict && !/^(?:INT|INTEGER|REAL|TEXT|BLOB|ANY)$/i.test(baseType)) {
    throw new ValidationError(
      `Invalid type '${col.type}' for column '${col.name}' in STRICT mode: only INT, INTEGER, REAL, TEXT, BLOB, or ANY are allowed`,
      "INVALID_DATATYPE",
    );
  }

  const parts = [`${safeColName} ${safeType}`];
  if (col.primaryKey && !hasInlinePk) parts.push("PRIMARY KEY");
  if (col.autoIncrement && !hasInlineAutoInc) parts.push("AUTOINCREMENT");
  if (col.unique && !isColPk && !hasInlineUnique) parts.push("UNIQUE");
  if (!col.nullable && !hasInlineNotNull) parts.push("NOT NULL");

  if (col.generatedAs && col.defaultValue !== undefined) {
    throw new ValidationError(`Column '${col.name}' cannot have both generatedAs and defaultValue`);
  }
  if (col.generatedType && !col.generatedAs) {
    throw new ValidationError(`Column '${col.name}' cannot have generatedType without generatedAs`);
  }

  if (col.generatedAs) {
    const { expr: cleanedGeneratedAs, inferredGeneratedType } = unwrapOuterConstraintKeyword(col.generatedAs, "generated");
    if (col.generatedType !== undefined && inferredGeneratedType !== undefined && col.generatedType !== inferredGeneratedType) {
      throw new ValidationError(
        `Conflicting generatedType for column '${col.name}': '${col.generatedType}' conflicts with '${inferredGeneratedType}' in generatedAs`,
      );
    }
    validateParenthesizedDdlExpression(cleanedGeneratedAs, `generatedAs expression for column '${col.name}'`);
    const type = (col.generatedType ?? inferredGeneratedType) === "STORED" ? "STORED" : "VIRTUAL";
    parts.push(`GENERATED ALWAYS AS (${cleanedGeneratedAs}) ${type}`);
  } else if (col.defaultValue !== undefined) {
    const defaultVal = await formatColumnDefaultValue(adapter, col.name, col.defaultValue);
    parts.push(`DEFAULT ${defaultVal}`);
  }
  if (col.check !== undefined) {
    const { expr: cleanedColCheck } = unwrapOuterConstraintKeyword(col.check, "check");
    validateParenthesizedDdlExpression(cleanedColCheck, `CHECK constraint for column '${col.name}'`);
    parts.push(`CHECK (${cleanedColCheck})`);
  }
  return { def: parts.join(" "), isColPk };
}

export async function buildColumnDefinitions(
  adapter: SqliteAdapter,
  input: CreateTableInput,
): Promise<{
  columnDefs: string[];
  seenColNamesLower: Set<string>;
  hasColumnPrimaryKey: boolean;
}> {
  const seenColNamesLower = new Set<string>();
  for (const col of input.columns) {
    const rawColName = unquoteIdentifier(col.name);
    if (rawColName.trim() === "") {
      throw new ValidationError(`Invalid column name '${col.name}': column name cannot be empty or whitespace`);
    }
    const lowerColName = rawColName.toLowerCase();
    if (seenColNamesLower.has(lowerColName)) {
      throw new ValidationError(`Duplicate column name '${rawColName}'`, "DUPLICATE_COLUMN");
    }
    seenColNamesLower.add(lowerColName);
  }

  const results = await Promise.all(
    input.columns.map((col) => buildSingleColumnDefinition(adapter, input, col)),
  );
  return {
    columnDefs: results.map((r) => r.def),
    seenColNamesLower,
    hasColumnPrimaryKey: results.some((r) => r.isColPk),
  };
}

async function buildForeignKeyClause(
  adapter: SqliteAdapter,
  fk: NonNullable<CreateTableInput["foreignKeys"]>[number],
  parsed: { schema?: string; table: string },
  seenColNamesLower: Set<string>,
  effectiveTableSchema: string,
): Promise<string> {
  let rawFkCol = unquoteIdentifier(fk.column);
  if (rawFkCol.trim() === "") {
    throw new ValidationError("Foreign key column name cannot be empty or whitespace");
  }
  if (!seenColNamesLower.has(rawFkCol.toLowerCase())) {
    const strippedFkCol = stripRedundantColumnQualifier(fk.column, seenColNamesLower, parsed.table, parsed.schema);
    if (strippedFkCol === undefined) {
      throw new ValidationError(`Foreign key column '${rawFkCol}' does not exist in table column definitions`);
    }
    rawFkCol = strippedFkCol;
  }
  const safeColumn = quoteSingleIdentifier(rawFkCol);

  const trimmedTargetTable = fk.targetTable.trim();
  const parsedTarget = parseTableReference(trimmedTargetTable);
  let rawTargetTable = unquoteIdentifier(fk.targetTable);
  if (
    !isEntirelyQuotedIdentifier(trimmedTargetTable) &&
    parsedTarget.schema !== undefined &&
    parsedTarget.schema.trim() !== ""
  ) {
    const targetSchemaRaw = unquoteIdentifier(parsedTarget.schema.trim());
    const targetSchemaLower = targetSchemaRaw.toLowerCase();
    if (targetSchemaLower === effectiveTableSchema) {
      rawTargetTable = unquoteIdentifier(parsedTarget.table);
    } else {
      const knownSchemas = await getDatabaseSchemas(adapter);
      if (knownSchemas.some((s) => s.toLowerCase() === targetSchemaLower)) {
        throw new ValidationError(
          `Cross-schema foreign keys are not supported in SQLite: table in schema '${parsed.schema ?? "main"}' cannot reference '${fk.targetTable}' in schema '${targetSchemaRaw}'`,
        );
      }
    }
  }
  if (rawTargetTable.trim() === "") {
    throw new ValidationError("Foreign key targetTable cannot be empty or whitespace");
  }

  let fkStr = `FOREIGN KEY (${safeColumn}) REFERENCES ${quoteSingleIdentifier(rawTargetTable)}`;
  if (fk.targetColumn) {
    let rawTargetCol = unquoteIdentifier(fk.targetColumn);
    if (!isEntirelyQuotedIdentifier(fk.targetColumn.trim())) {
      const strippedTargetCol = stripRedundantColumnQualifier(fk.targetColumn, new Set(), rawTargetTable, parsed.schema);
      if (strippedTargetCol !== undefined) rawTargetCol = strippedTargetCol;
    }
    if (rawTargetCol.trim() === "") {
      throw new ValidationError("Foreign key targetColumn cannot be empty or whitespace");
    }
    fkStr += `(${quoteSingleIdentifier(rawTargetCol)})`;
  }
  if (fk.onDelete) fkStr += ` ON DELETE ${fk.onDelete}`;
  if (fk.onUpdate) fkStr += ` ON UPDATE ${fk.onUpdate}`;
  return fkStr;
}

function buildPrimaryKeyClause(
  primaryKey: string[],
  parsed: { schema?: string; table: string },
  seenColNamesLower: Set<string>,
): string {
  const seenPkColsLower = new Set<string>();
  const pkCols = primaryKey
    .map((col) => {
      let rawPkCol = unquoteIdentifier(col);
      if (rawPkCol.trim() === "") {
        throw new ValidationError("Primary key column name cannot be empty or whitespace");
      }
      if (!seenColNamesLower.has(rawPkCol.toLowerCase())) {
        const strippedPkCol = stripRedundantColumnQualifier(col, seenColNamesLower, parsed.table, parsed.schema);
        if (strippedPkCol !== undefined) rawPkCol = strippedPkCol;
      }
      const lowerPkCol = rawPkCol.toLowerCase();
      if (!seenColNamesLower.has(lowerPkCol)) {
        throw new ResourceNotFoundError(`Column '${rawPkCol}' not found`, "COLUMN_NOT_FOUND", {
          suggestion: "Primary key column must be defined in the table columns array.",
          resourceType: "column",
          resourceName: rawPkCol,
        });
      }
      if (seenPkColsLower.has(lowerPkCol)) {
        throw new ValidationError(`Duplicate column '${rawPkCol}' in table PRIMARY KEY constraint`, "DUPLICATE_COLUMN");
      }
      seenPkColsLower.add(lowerPkCol);
      return quoteSingleIdentifier(rawPkCol);
    })
    .join(", ");
  return `PRIMARY KEY (${pkCols})`;
}

export async function buildTableConstraints(
  adapter: SqliteAdapter,
  input: CreateTableInput,
  parsed: { schema?: string; table: string },
  seenColNamesLower: Set<string>,
  hasColumnPrimaryKey: boolean,
): Promise<string[]> {
  const tableConstraints: string[] = [];
  const hasTablePrimaryKey = input.primaryKey !== undefined && input.primaryKey.length > 0;
  if (input.withoutRowid && !hasColumnPrimaryKey && !hasTablePrimaryKey) {
    throw new ValidationError(`A PRIMARY KEY is required for WITHOUT ROWID table '${parsed.table}'`, "MISSING_PRIMARY_KEY");
  }

  if (input.foreignKeys && input.foreignKeys.length > 0) {
    const effectiveTableSchema = (parsed.schema ?? "main").toLowerCase();
    const fkClauses = await input.foreignKeys.reduce<Promise<string[]>>(
      async (accPromise, fk) => {
        const acc = await accPromise;
        acc.push(await buildForeignKeyClause(adapter, fk, parsed, seenColNamesLower, effectiveTableSchema));
        return acc;
      },
      Promise.resolve([]),
    );
    tableConstraints.push(...fkClauses);
  }

  if (input.primaryKey && input.primaryKey.length > 0) {
    tableConstraints.push(buildPrimaryKeyClause(input.primaryKey, parsed, seenColNamesLower));
  }

  if (input.checkConstraints && input.checkConstraints.length > 0) {
    for (const chk of input.checkConstraints) {
      const { expr: cleanedChk } = unwrapOuterConstraintKeyword(chk, "check");
      validateParenthesizedDdlExpression(cleanedChk, "table CHECK constraint");
      tableConstraints.push(`CHECK (${cleanedChk})`);
    }
  }

  return tableConstraints;
}
