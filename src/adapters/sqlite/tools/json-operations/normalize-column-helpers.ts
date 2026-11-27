/**
 * JSON Normalize Column Helpers
 *
 * Parameter parsing, target/STRICT validation, and select-query construction
 * for sqlite_json_normalize_column.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonNormalizeColumnCodeModeValidationSchema,
  JsonNormalizeColumnValidationSchema,
  prepareJsonNormalizeForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonNormalizeColumnInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import { hasOccVersionColumn } from "./transform.js";

export async function parseNormalizeColumnParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonNormalizeColumnInput> {
  if (!isCodeMode) {
    return JsonNormalizeColumnValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonNormalizeColumnCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "normalizeColumn",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonNormalizeColumnCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = prepareJsonNormalizeForShift(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonNormalizeColumnCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "outputFormat",
  );
  const dotted = await resolveDottedTableColumnParam(
    adapter,
    shifted,
    "outputFormat",
  );
  return JsonNormalizeColumnCodeModeValidationSchema.parse(dotted);
}

function validateStrictNormalizeColumn(
  colDeclaredType: string,
  safeColumn: string,
  tableName: string,
  outputFormat: "preserve" | "text" | "jsonb" | undefined,
): void {
  if (colDeclaredType === "") return;
  if (
    colDeclaredType === "INT" ||
    colDeclaredType === "INTEGER" ||
    colDeclaredType === "REAL"
  ) {
    throw new ValidationError(
      `Cannot normalize '${unquoteIdentifier(safeColumn)}' (${colDeclaredType}) in STRICT table '${tableName}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
      "VALIDATION_ERROR",
    );
  }
  if (
    outputFormat === "jsonb" &&
    colDeclaredType !== "BLOB" &&
    colDeclaredType !== "ANY"
  ) {
    throw new ValidationError(
      `Cannot normalize '${unquoteIdentifier(safeColumn)}' (${colDeclaredType}) to binary JSONB in STRICT table '${tableName}'. STRICT tables only allow binary JSONB in BLOB or ANY columns.`,
      "VALIDATION_ERROR",
    );
  }
  if (outputFormat === "text" && colDeclaredType === "BLOB") {
    throw new ValidationError(
      `Cannot normalize '${unquoteIdentifier(safeColumn)}' (BLOB) to text JSON in STRICT table '${tableName}'. STRICT tables do not allow TEXT values in BLOB columns.`,
      "VALIDATION_ERROR",
    );
  }
}

export interface ValidatedNormalizeTarget {
  safeColumn: string;
  normalizedConditions: JsonNormalizeColumnInput["conditions"];
  isWithoutRowid: boolean;
  isStrictBlob: boolean;
}

async function validateNormalizeTableType(
  adapter: SqliteAdapter,
  tableName: string,
  schema: string,
): Promise<{ isWithoutRowid: boolean; isStrict: boolean }> {
  const tableTypeInfo = await adapter.executeReadQuery(
    "SELECT type, schema, wr, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
    [tableName, schema],
  );
  const resolvedRow = tableTypeInfo.rows?.[0];
  const tableType = resolvedRow?.["type"];
  if (tableType === "view") {
    throw new ValidationError(
      "Cannot normalize columns in a view",
      "VALIDATION_ERROR",
    );
  }
  if (tableType === "virtual" || tableType === "shadow") {
    throw new ValidationError(
      `Cannot normalize columns in a ${tableType} table`,
      "VALIDATION_ERROR",
    );
  }
  return {
    isWithoutRowid: Number(resolvedRow?.["wr"] ?? 0) === 1,
    isStrict: Number(resolvedRow?.["strict"] ?? 0) === 1,
  };
}

export async function resolveAndValidateNormalizeTarget(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
): Promise<ValidatedNormalizeTarget> {
  const { table: tableName, schema } = resolvedTarget;
  if (
    tableName.toLowerCase().startsWith("sqlite_") ||
    isSpatialiteSystemTable(tableName)
  ) {
    throw new ValidationError(
      "Cannot modify system tables",
      "VALIDATION_ERROR",
    );
  }
  await assertNotShadowTableTarget(adapter, schema, tableName, input.table);
  if (unquoteIdentifier(input.column).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot normalize _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  const { isWithoutRowid, isStrict } = await validateNormalizeTableType(
    adapter,
    tableName,
    schema,
  );
  const { safeColumn, normalizedConditions } =
    await resolveValidatedColumnAndConditions(
      adapter,
      input.table,
      resolvedTarget,
      input.column,
      input.conditions,
    );
  if (unquoteIdentifier(safeColumn).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot normalize _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  const colXInfo = await adapter.executeReadQuery(
    "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
    [tableName, schema, unquoteIdentifier(safeColumn)],
  );
  const colInfoRow = colXInfo.rows?.[0];
  const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
  if (colHidden === 2 || colHidden === 3) {
    throw new ValidationError(
      `Cannot normalize generated column '${unquoteIdentifier(safeColumn)}'`,
      "VALIDATION_ERROR",
    );
  }

  const colDeclaredType =
    isStrict && typeof colInfoRow?.["type"] === "string"
      ? colInfoRow["type"].trim().toUpperCase()
      : "";
  if (isStrict) {
    validateStrictNormalizeColumn(
      colDeclaredType,
      safeColumn,
      tableName,
      input.outputFormat,
    );
  }

  return {
    safeColumn,
    normalizedConditions,
    isWithoutRowid,
    isStrictBlob: isStrict && colDeclaredType === "BLOB",
  };
}

export async function validateNormalizeOccVersion(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; schema: string },
  expectedVersion: number | undefined,
): Promise<ErrorResponse | null> {
  if (expectedVersion === undefined) {
    const isVersioned = await hasOccVersionColumn(
      adapter,
      resolvedTarget.table,
      resolvedTarget.schema,
    );
    if (isVersioned) {
      return formatHandlerError(
        new ConflictError(
          `expectedVersion is required when updating versioned table '${rawTable}'`,
          "CONFLICT_ERROR",
          {
            conflictType: "missing_expected_version",
            suggestion:
              "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
          },
        ),
      );
    }
    return null;
  }

  try {
    await validateColumnExists(adapter, rawTable, "_version");
  } catch {
    throw new ValidationError(
      `expectedVersion was provided, but table '${rawTable}' is not versioned (missing _version column)`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Remove expectedVersion from your request, or add a _version column to the table.",
      },
    );
  }
  return null;
}

export interface NormalizeSelectQueryPlan {
  selectSql: string;
  queryParams: unknown[];
  idColumns: string[];
  unshadowedRowid: string | undefined;
}

async function resolveNormalizeValidExprs(
  adapter: SqliteAdapter,
  column: string,
): Promise<{ isValidExpr: string; isJsonbExpr: string }> {
  const health =
    typeof adapter.getHealth === "function"
      ? await adapter.getHealth()
      : { version: "3.46.0" };
  const version = health.version || "0.0.0";
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (match) {
    const major = parseInt(match[1] || "0", 10);
    const minor = parseInt(match[2] || "0", 10);
    if (major > 3 || (major === 3 && minor >= 45)) {
      return {
        isValidExpr: `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 9), 0) != 0`,
        isJsonbExpr: `typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) != 0`,
      };
    }
  }
  return {
    isValidExpr: `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) != 0`,
    isJsonbExpr: "0",
  };
}

export async function buildNormalizeSelectQuery(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  target: ValidatedNormalizeTarget,
): Promise<NormalizeSelectQueryPlan> {
  const { safeColumn: column, normalizedConditions, isWithoutRowid } = target;
  const { isValidExpr, isJsonbExpr } = await resolveNormalizeValidExprs(
    adapter,
    column,
  );

  const tableInfo = await adapter.executeReadQuery(
    "SELECT * FROM pragma_table_info(?, ?)",
    [resolvedTarget.table, resolvedTarget.schema],
  );
  const allColNamesLower = new Set(
    (tableInfo.rows ?? [])
      .filter((r) => typeof r["name"] === "string")
      .map((r) => String(r["name"]).toLowerCase()),
  );
  const unshadowedRowid = !isWithoutRowid
    ? (["_rowid_", "rowid", "oid"] as const).find(
        (alias) => !allColNamesLower.has(alias),
      )
    : undefined;
  const pkColumns = (tableInfo.rows ?? [])
    .filter((r) => Number(r["pk"]) > 0)
    .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
    .map((r) => String(r["name"]));

  const useRowId = pkColumns.length === 0;
  if (useRowId && unshadowedRowid === undefined) {
    throw new ValidationError(
      `Cannot normalize keyless table '${input.table}' because all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns`,
      "VALIDATION_ERROR",
    );
  }
  const idColumns = useRowId
    ? [unshadowedRowid ?? "_rowid_"]
    : pkColumns.map((c) => quoteSingleIdentifier(c));
  const selectCols = idColumns
    .map(
      (c, i) =>
        `CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN CAST(${c} AS TEXT) ELSE ${c} END AS _id_${i}_, CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN 1 ELSE 0 END AS _id_bigint_${i}_`,
    )
    .join(", ");
  const rowidFallbackSelect =
    !useRowId && unshadowedRowid !== undefined
      ? `, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN CAST(${unshadowedRowid} AS TEXT) ELSE ${unshadowedRowid} END AS _mcp_rowid_, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN 1 ELSE 0 END AS _mcp_rowid_bigint_`
      : "";

  let selectSql = `SELECT ${selectCols}${rowidFallbackSelect}, ${column} as raw_data, typeof(${column}) as raw_type, CASE WHEN ${isValidExpr} THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} THEN 1 ELSE 0 END as is_valid, CASE WHEN ${isJsonbExpr} THEN 1 ELSE 0 END as is_jsonb FROM ${resolvedTarget.safeTable}`;
  const queryParams: unknown[] = [];
  const whereClauses: string[] = [];
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      whereClauses.push(`(${whereSql})`);
      queryParams.push(...whereParams);
    }
  }
  if (input.expectedVersion !== undefined) {
    whereClauses.push(`typeof(_version) = 'integer' AND _version = ?`);
    queryParams.push(input.expectedVersion);
  }
  if (whereClauses.length > 0) {
    selectSql += ` WHERE ${whereClauses.join(" AND ")}`;
  }

  return { selectSql, queryParams, idColumns, unshadowedRowid };
}
