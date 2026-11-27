/**
 * JSONB Convert Tool
 *
 * Convert a text JSON column to JSONB binary format for faster processing.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonbConvertCodeModeValidationSchema,
  JsonbConvertOutputSchema,
  JsonbConvertSchema,
  JsonbConvertValidationSchema,
  prepareJsonbConvertForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonbConvertInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import { supportsJsonValidMode9 } from "./mutation-helpers.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { hasOccVersionColumn } from "./transform.js";

async function parseJsonbConvertParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonbConvertInput> {
  if (!isCodeMode) {
    return JsonbConvertValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonbConvertCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "jsonbConvert",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonbConvertCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = prepareJsonbConvertForShift(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonbConvertCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "whereClause",
  );
  const aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    shifted,
    "expectedVersion",
  );
  return JsonbConvertCodeModeValidationSchema.parse(aliasedParams);
}

async function validateJsonbTableAndColumnInfo(
  adapter: SqliteAdapter,
  tableName: string,
  schema: string,
  safeColumn: string,
): Promise<void> {
  const tableTypeInfo = await adapter.executeReadQuery(
    "SELECT type, schema, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
    [tableName, schema],
  );
  const resolvedRow = tableTypeInfo.rows?.[0];
  const tableType = resolvedRow?.["type"];
  const isStrict = Number(resolvedRow?.["strict"] ?? 0) === 1;
  if (tableType === "view") {
    throw new ValidationError(
      "Cannot convert columns in a view",
      "VALIDATION_ERROR",
    );
  }
  if (tableType === "virtual" || tableType === "shadow") {
    throw new ValidationError(
      `Cannot convert columns in a ${tableType} table`,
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
      `Cannot convert generated column '${unquoteIdentifier(safeColumn)}' to JSONB`,
      "VALIDATION_ERROR",
    );
  }
  if (isStrict && typeof colInfoRow?.["type"] === "string") {
    const colDeclaredType = colInfoRow["type"].trim().toUpperCase();
    if (
      colDeclaredType !== "" &&
      colDeclaredType !== "BLOB" &&
      colDeclaredType !== "ANY"
    ) {
      throw new ValidationError(
        `Cannot convert '${unquoteIdentifier(safeColumn)}' (${colDeclaredType}) to binary JSONB in STRICT table '${tableName}'. STRICT tables only allow binary JSONB in BLOB or ANY columns.`,
        "VALIDATION_ERROR",
      );
    }
  }
}

async function resolveAndValidateJsonbTarget(
  adapter: SqliteAdapter,
  input: JsonbConvertInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
): Promise<{
  safeColumn: string;
  normalizedConditions: JsonbConvertInput["conditions"];
}> {
  const tableName = resolvedTarget.table;
  if (
    tableName.toLowerCase().startsWith("sqlite_") ||
    isSpatialiteSystemTable(tableName)
  ) {
    throw new ValidationError(
      "Cannot modify system tables",
      "VALIDATION_ERROR",
    );
  }
  await assertNotShadowTableTarget(
    adapter,
    resolvedTarget.schema,
    tableName,
    input.table,
  );
  if (unquoteIdentifier(input.column).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot convert _version column to JSONB. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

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
      "Cannot convert _version column to JSONB. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  await validateJsonbTableAndColumnInfo(
    adapter,
    tableName,
    resolvedTarget.schema,
    safeColumn,
  );
  return { safeColumn, normalizedConditions };
}

async function resolveJsonbConvertValidExprs(
  adapter: SqliteAdapter,
  column: string,
): Promise<{ isValidExpr: string; textJsonCheck: string }> {
  if (!isJsonbSupported()) {
    throw new ValidationError(
      "JSONB not supported (requires SQLite 3.45+)",
      "FEATURE_UNAVAILABLE",
      {
        suggestion:
          "Current SQLite version does not support JSONB. Data remains as text JSON.",
      },
    );
  }
  const useMode9 = await supportsJsonValidMode9(adapter);
  if (useMode9) {
    return {
      isValidExpr: `COALESCE(json_valid(${column}, 9), 0) != 0`,
      textJsonCheck: `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 1), 0) != 0 AND COALESCE(json_valid(${column}, 8), 0) = 0`,
    };
  }
  return {
    isValidExpr: `json_error_position(${column}) = 0`,
    textJsonCheck: `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) = 1`,
  };
}

async function validateJsonbConvertOcc(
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

async function countJsonbConvertMatches(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  isValidExpr: string,
  baseWhere: string,
  whereParamsList: unknown[],
  expectedVersion: number | undefined,
): Promise<{ matchedTotal: number | undefined; invalidCount: number }> {
  let countSql = `SELECT count(*) as total, sum(CASE WHEN typeof(${column}) IN ('text', 'blob') AND NOT (${isValidExpr}) THEN 1 ELSE 0 END) as invalidCount FROM ${table}`;
  const countWhereParts: string[] = [];
  const countParams: unknown[] = [...whereParamsList];
  if (baseWhere !== "") {
    countWhereParts.push(`(${baseWhere})`);
  }
  if (expectedVersion !== undefined) {
    countWhereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
    countParams.push(expectedVersion);
  }
  if (countWhereParts.length > 0) {
    countSql += ` WHERE ${countWhereParts.join(" AND ")}`;
  }

  let invalidCount = 0;
  let matchedTotal: number | undefined;
  try {
    const countResult = await adapter.executeReadQuery(countSql, countParams);
    const firstRow = countResult.rows?.[0];
    if (firstRow !== undefined) {
      const rawTotal = firstRow["total"];
      if (rawTotal != null) {
        matchedTotal = Number(rawTotal);
      }
      const rawInvalid = firstRow["invalidCount"];
      invalidCount = rawInvalid != null ? Number(rawInvalid) : 0;
    }
  } catch {
    // Ignore count errors, e.g., if column doesn't exist, the update will throw
  }
  return { matchedTotal, invalidCount };
}

async function executeJsonbConvertUpdate(
  adapter: SqliteAdapter,
  input: JsonbConvertInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  column: string,
  normalizedConditions: JsonbConvertInput["conditions"],
): Promise<Record<string, unknown> | ErrorResponse> {
  const { isValidExpr, textJsonCheck } = await resolveJsonbConvertValidExprs(
    adapter,
    column,
  );

  const whereParamsList: unknown[] = [];
  let baseWhere = "";
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      baseWhere = whereSql;
      whereParamsList.push(...whereParams);
    }
  }

  const occError = await validateJsonbConvertOcc(
    adapter,
    input.table,
    resolvedTarget,
    input.expectedVersion,
  );
  if (occError) return occError;

  const { matchedTotal, invalidCount } = await countJsonbConvertMatches(
    adapter,
    resolvedTarget.safeTable,
    column,
    isValidExpr,
    baseWhere,
    whereParamsList,
    input.expectedVersion,
  );

  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
  let sql = `UPDATE ${resolvedTarget.safeTable} SET ${column} = jsonb(${column})${versionUpdate} WHERE ${textJsonCheck}`;
  const writeParams: unknown[] = [...whereParamsList];
  if (baseWhere !== "") {
    sql += ` AND (${baseWhere})`;
  }
  if (input.expectedVersion !== undefined) {
    sql += ` AND typeof(_version) = 'integer' AND _version = ?`;
    writeParams.push(input.expectedVersion);
  }

  const result = await adapter.executeWriteQuery(sql, writeParams);
  if (
    result.rowsAffected === 0 &&
    input.expectedVersion !== undefined &&
    (matchedTotal === 0 || matchedTotal === undefined)
  ) {
    return formatHandlerError(
      new ConflictError(
        `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
        "CONFLICT_ERROR",
        {
          conflictType: "version_mismatch_or_not_found",
          suggestion: "Verify the row exists and the version matches.",
        },
      ),
    );
  }

  return {
    success: true,
    message: `Converted ${result.rowsAffected} rows to JSONB format`,
    rowsAffected: result.rowsAffected,
    hint:
      invalidCount > 0
        ? `Skipped ${invalidCount} rows with malformed JSON.`
        : undefined,
  };
}

async function handleJsonbConvert(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonbConvertInput;
  try {
    input = await parseJsonbConvertParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const tableError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (tableError) return tableError;

    const resolvedTarget = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    const { safeColumn: column, normalizedConditions } =
      await resolveAndValidateJsonbTarget(adapter, input, resolvedTarget);
    return await executeJsonbConvertUpdate(
      adapter,
      input,
      resolvedTarget,
      column,
      normalizedConditions,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Convert text JSON column to JSONB binary format
 */
export function createJsonbConvertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_jsonb_convert",
    description:
      "Convert a text JSON column to JSONB binary format for faster processing. Requires SQLite 3.45+.",
    group: "json",
    inputSchema: JsonbConvertSchema,
    outputSchema: JsonbConvertOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSONB Convert"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonbConvert(adapter, params, context),
  };
}
