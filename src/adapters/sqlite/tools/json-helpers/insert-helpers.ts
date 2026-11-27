/**
 * JSON Insert Helpers
 *
 * Code Mode positional/attached-DB argument-swapping recovery, table metadata
 * inspection, and otherColumns validation for sqlite_json_insert.
 */

import {
  JsonInsertCodeModeValidationSchema,
  type JsonInsertInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { validateConvenienceTableExists } from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { normalizeBindValue } from "../core/bind-values.js";
import { unwrapSingleStringFields } from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import { assertMutableTableTarget } from "../table-validation.js";
import { validateNoNullByteKeys } from "./merge.js";

export const INSERT_ALIAS_MAP = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  jsonColumn: "column",
  dataColumn: "column",
  value: "data",
  json: "data",
  document: "data",
  doc: "data",
  additionalColumns: "otherColumns",
  extraColumns: "otherColumns",
} as const;

export interface InsertTableMetadata {
  generatedCols: Set<string>;
  isWithoutRowid: boolean;
  isStrictTextMainCol: boolean;
  isStrictBlobMainCol: boolean;
}

async function tryShiftDottedTableColumn(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
  params: unknown,
  parsedShift: { schema?: string; table: string },
): Promise<JsonInsertInput | null> {
  if (
    parsedShift.schema === undefined ||
    parsedShift.schema === "" ||
    ["main", "temp"].includes(parsedShift.schema.toLowerCase()) ||
    parsedShift.table === ""
  ) {
    return null;
  }
  const candidateTblError = await validateConvenienceTableExists(
    adapter,
    parsedShift.schema,
    true,
  );
  if (candidateTblError) return null;

  try {
    await validateColumnExists(adapter, parsedShift.schema, parsedShift.table);
    if (input.otherColumns === undefined && isRecord(input.data)) {
      return {
        table: parsedShift.schema,
        column: parsedShift.table,
        data: input.column,
        otherColumns: input.data,
      };
    }
    const reconstructedDoc: Record<string, unknown> = {
      column: input.column,
      data: input.data,
      ...(input.otherColumns ? { otherColumns: input.otherColumns } : {}),
    };
    if (isRecord(params)) {
      for (const [k, v] of Object.entries(params)) {
        if (k !== "table" && !(k in reconstructedDoc)) {
          reconstructedDoc[k] = v;
        }
      }
    }
    return {
      table: parsedShift.schema,
      column: parsedShift.table,
      data: reconstructedDoc,
    };
  } catch {
    return null;
  }
}

async function tryShiftAttachedSchema(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
): Promise<JsonInsertInput | null> {
  const cleanSchema = unquoteIdentifier(input.table.trim()).trim();
  const cleanTbl = unquoteIdentifier(input.column.trim()).trim();
  if (
    cleanSchema === "" ||
    cleanTbl === "" ||
    ["main", "temp"].includes(cleanSchema.toLowerCase())
  ) {
    return null;
  }
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
  const candidateQualified = isSimple
    ? `${cleanSchema}.${cleanTbl}`
    : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;

  const attachedTblError = await validateConvenienceTableExists(
    adapter,
    candidateQualified,
    true,
  );
  if (attachedTblError) return null;

  try {
    if (typeof input.data === "string" && input.otherColumns !== undefined) {
      await validateColumnExists(adapter, candidateQualified, input.data);
      return {
        table: candidateQualified,
        column: input.data,
        data: input.otherColumns,
      };
    }
    if (isRecord(input.data)) {
      const reAliased = unwrapSingleStringFields(
        resolveAliases(
          { ...input.data, table: candidateQualified },
          INSERT_ALIAS_MAP,
        ),
        ["table", "column"],
      );
      const candidateInput =
        JsonInsertCodeModeValidationSchema.parse(reAliased);
      await validateColumnExists(
        adapter,
        candidateInput.table,
        candidateInput.column,
      );
      return candidateInput;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resolve table existence, performing positional/attached-DB argument-swapping recovery
 * strictly in Code Mode.
 */
export async function resolveInsertTableTargetInput(
  adapter: SqliteAdapter,
  initialInput: JsonInsertInput,
  params: unknown,
  isCodeMode: boolean,
): Promise<{ input: JsonInsertInput; tableError: ErrorResponse | null }> {
  const tableError = await validateConvenienceTableExists(
    adapter,
    initialInput.table,
    isCodeMode,
  );
  if (!tableError || !isCodeMode) {
    return { input: initialInput, tableError };
  }

  const parsedShift = parseTableReference(initialInput.table);
  const shifted =
    parsedShift.schema !== undefined
      ? await tryShiftDottedTableColumn(adapter, initialInput, params, parsedShift)
      : await tryShiftAttachedSchema(adapter, initialInput);

  if (shifted !== null) {
    return { input: shifted, tableError: null };
  }
  return { input: initialInput, tableError };
}

function classifyMainInsertColumn(
  row: Record<string, unknown>,
  resolvedMainCol: string,
  table: string,
  isStrict: boolean,
): { isStrictTextMainCol: boolean; isStrictBlobMainCol: boolean } {
  const cHidden = Number(row["hidden"] ?? 0);
  if (cHidden === 2 || cHidden === 3) {
    throw new ValidationError(
      `Cannot insert into generated column '${resolvedMainCol}'`,
      "GENERATED_COLUMN_MODIFICATION",
    );
  }
  const colDeclaredType =
    isStrict && typeof row["type"] === "string"
      ? row["type"].trim().toUpperCase()
      : "";
  if (
    isStrict &&
    (colDeclaredType === "INT" ||
      colDeclaredType === "INTEGER" ||
      colDeclaredType === "REAL")
  ) {
    throw new ValidationError(
      `Cannot insert JSON into '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
      "DATATYPE_MISMATCH",
    );
  }
  return {
    isStrictTextMainCol: isStrict && colDeclaredType === "TEXT",
    isStrictBlobMainCol: isStrict && colDeclaredType === "BLOB",
  };
}

/**
 * Inspect target table type, STRICT affinity, WITHOUT ROWID flag, and generated columns.
 */
export async function inspectInsertTableMetadata(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  resolvedMainCol: string,
): Promise<InsertTableMetadata> {
  await assertMutableTableTarget(adapter, schema, table, table, "insert into");
  const normalizedMainCol = resolvedMainCol.toLowerCase();
  const generatedCols = new Set<string>();
  let isStrictTextMainCol = false;
  let isStrictBlobMainCol = false;

  const tableTypeInfo = await adapter.executeReadQuery(
    "SELECT type, strict, wr FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
    [table, schema],
  );
  const resolvedTableRow = tableTypeInfo.rows?.[0];
  const tableType = resolvedTableRow?.["type"];
  if (tableType === "virtual" || tableType === "shadow") {
    throw new ValidationError(
      `Cannot insert JSON into a ${tableType} table`,
      "VALIDATION_ERROR",
    );
  }
  const isWithoutRowid = Number(resolvedTableRow?.["wr"] ?? 0) === 1;
  const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
  const colXInfo = await adapter.executeReadQuery(
    "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)",
    [table, schema],
  );
  for (const row of colXInfo.rows ?? []) {
    const cName = typeof row["name"] === "string" ? row["name"] : "";
    const cHidden = Number(row["hidden"] ?? 0);
    if (cHidden === 2 || cHidden === 3) {
      generatedCols.add(cName.toLowerCase());
    }
    if (cName.toLowerCase() === normalizedMainCol) {
      const flags = classifyMainInsertColumn(
        row,
        resolvedMainCol,
        table,
        isStrict,
      );
      isStrictTextMainCol = flags.isStrictTextMainCol;
      isStrictBlobMainCol = flags.isStrictBlobMainCol;
    }
  }

  return {
    generatedCols,
    isWithoutRowid,
    isStrictTextMainCol,
    isStrictBlobMainCol,
  };
}

async function validateAndPushOtherColumn(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
  resolvedTarget: { table: string; schema: string },
  normalizedMainCol: string,
  generatedCols: Set<string>,
  seenOtherCols: Set<string>,
  safeKeys: string[],
  queryParams: unknown[],
  key: string,
  otherColumns: Record<string, unknown>,
  isCodeMode: boolean,
): Promise<void> {
  const rawSafeKey = quoteTableColumn(
    key,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  if (unquoteIdentifier(rawSafeKey).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually set _version column in otherColumns. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  const resolvedOtherCol = await validateColumnExists(
    adapter,
    input.table,
    key,
    isCodeMode,
  );
  const safeKey = quoteSingleIdentifier(resolvedOtherCol);
  const normalizedKey = resolvedOtherCol.toLowerCase();

  if (normalizedKey === normalizedMainCol) {
    throw new ValidationError(
      `otherColumns cannot contain the primary JSON column '${input.column}' (found '${key}')`,
      "VALIDATION_ERROR",
      { suggestion: "Remove the primary JSON column from otherColumns." },
    );
  }
  if (normalizedKey === "_version") {
    throw new ValidationError(
      "Cannot manually set _version column in otherColumns. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }
  if (generatedCols.has(normalizedKey)) {
    throw new ValidationError(
      `Cannot insert into generated column '${resolvedOtherCol}' in otherColumns`,
      "GENERATED_COLUMN_MODIFICATION",
    );
  }
  if (seenOtherCols.has(normalizedKey)) {
    throw new ValidationError(
      `Duplicate column '${key}' in otherColumns`,
      "VALIDATION_ERROR",
      { suggestion: "Provide each column at most once in otherColumns." },
    );
  }
  seenOtherCols.add(normalizedKey);

  const rawVal = otherColumns[key];
  if (typeof rawVal === "function" || typeof rawVal === "symbol") {
    throw new ValidationError(
      `Unsupported value type for column '${key}' in otherColumns`,
      "VALIDATION_ERROR",
    );
  }
  validateNoNullByteKeys(rawVal);
  safeKeys.push(safeKey);
  queryParams.push(normalizeBindValue(rawVal));
}

/**
 * Validate `otherColumns` sequentially and return safe quoted column identifiers.
 */
export async function resolveInsertOtherColumns(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
  resolvedTarget: { table: string; schema: string },
  normalizedMainCol: string,
  generatedCols: Set<string>,
  queryParams: unknown[],
  isCodeMode = false,
): Promise<string[]> {
  if (!input.otherColumns) return [];
  const otherColumns = input.otherColumns;
  const keys = Object.keys(otherColumns);
  const safeKeys: string[] = [];
  const seenOtherCols = new Set<string>();

  await keys.reduce<Promise<void>>(
    (chain, key) =>
      chain.then(() =>
        validateAndPushOtherColumn(
          adapter,
          input,
          resolvedTarget,
          normalizedMainCol,
          generatedCols,
          seenOtherCols,
          safeKeys,
          queryParams,
          key,
          otherColumns,
          isCodeMode,
        ),
      ),
    Promise.resolve(),
  );
  return safeKeys;
}
