/**
 * JSON Storage Info Tool
 *
 * Analyze storage format of a JSON column (text vs JSONB) and report statistics.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonStorageInfoCodeModeValidationSchema,
  JsonStorageInfoOutputSchema,
  JsonStorageInfoSchema,
  JsonStorageInfoValidationSchema,
  prepareJsonStorageInfoForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonStorageInfoInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { isJsonbSupported } from "../../json-utils.js";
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

async function parseJsonStorageInfoParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonStorageInfoInput> {
  if (!isCodeMode) {
    return JsonStorageInfoValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonStorageInfoCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "storageInfo",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonStorageInfoCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = prepareJsonStorageInfoForShift(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonStorageInfoCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "sampleSize",
  );
  const aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    shifted,
    "sampleSize",
  );
  return JsonStorageInfoCodeModeValidationSchema.parse(aliasedParams);
}

interface StorageValidExprs {
  isValidExpr: string;
  textCheck: string;
  jsonbCheck: string;
  blobTextCheck: string;
}

async function resolveStorageValidExprs(
  adapter: SqliteAdapter,
  col: string,
): Promise<StorageValidExprs> {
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
        isValidExpr: `json_valid(${col}, 9)`,
        textCheck: `json_valid(${col}, 1) != 0`,
        jsonbCheck: `json_valid(${col}, 8) != 0`,
        blobTextCheck: `json_valid(${col}, 1) != 0 AND json_valid(${col}, 8) = 0`,
      };
    }
  }
  const isValidExpr = `json_valid(${col})`;
  return {
    isValidExpr,
    textCheck: `json_valid(${col}) != 0`,
    jsonbCheck: "0",
    blobTextCheck: `${isValidExpr} != 0`,
  };
}

async function checkIsStrictNonBlobColumn(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  col: string,
): Promise<boolean> {
  try {
    const tableTypeInfo = await adapter.executeReadQuery(
      "SELECT strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
      [table, schema],
    );
    if (Number(tableTypeInfo.rows?.[0]?.["strict"] ?? 0) !== 1) {
      return false;
    }
    const colXInfo = await adapter.executeReadQuery(
      "SELECT type FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
      [table, schema, unquoteIdentifier(col)],
    );
    const colTypeVal = colXInfo.rows?.[0]?.["type"];
    if (typeof colTypeVal !== "string") {
      return false;
    }
    const colDeclaredType = colTypeVal.trim().toUpperCase();
    return (
      colDeclaredType !== "" &&
      colDeclaredType !== "BLOB" &&
      colDeclaredType !== "ANY"
    );
  } catch {
    return false;
  }
}

function buildStorageRecommendation(
  textCount: number,
  jsonbCount: number,
  invalidCount: number,
  unknownCount: number,
  isStrictNonBlobCol: boolean,
): string {
  let recommendation: string;
  if (textCount > 0 && jsonbCount > 0) {
    recommendation = `Column has mixed formats (${textCount} text, ${jsonbCount} JSONB). Run sqlite_jsonb_convert to unify.`;
  } else if (jsonbCount === 0 && textCount > 0) {
    recommendation = !isJsonbSupported()
      ? "Column uses text JSON. (JSONB requires SQLite 3.45+)"
      : isStrictNonBlobCol
        ? "Column uses text JSON in a STRICT table column that does not allow BLOB values (use ANY or BLOB column type for JSONB)."
        : "Column uses text JSON. Consider converting to JSONB for better performance.";
  } else if (jsonbCount > 0) {
    recommendation = "Column already uses JSONB format.";
  } else if (invalidCount > 0 || unknownCount > 0) {
    recommendation = "Column contains only malformed JSON or non-JSON data.";
  } else {
    recommendation = "No JSON data found in sample.";
  }

  if (invalidCount > 0 && (textCount > 0 || jsonbCount > 0)) {
    recommendation += ` Warning: found ${invalidCount} rows with malformed JSON.`;
  }
  return recommendation;
}

async function queryJsonStorageMetrics(
  adapter: SqliteAdapter,
  input: JsonStorageInfoInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  col: string,
  normalizedConditions: JsonStorageInfoInput["conditions"],
): Promise<Record<string, unknown>> {
  const exprs = await resolveStorageValidExprs(adapter, col);
  const queryParams: unknown[] = [];
  let baseWhere = "";
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      baseWhere = `WHERE ${whereSql}`;
      queryParams.push(...whereParams);
    }
  }

  // Push aggregation into SQLite to avoid OOM on large JSON payloads
  const sql = `
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN typeof(${col}) = 'text' AND COALESCE(${exprs.textCheck}, 0) THEN 1 
               WHEN typeof(${col}) = 'blob' AND COALESCE(${exprs.blobTextCheck}, 0) THEN 1 ELSE 0 END) as textCount,
      SUM(CASE WHEN typeof(${col}) = 'blob' AND COALESCE(${exprs.jsonbCheck}, 0) THEN 1 ELSE 0 END) as jsonbCount,
      SUM(CASE WHEN ${col} IS NULL THEN 1 ELSE 0 END) as nullCount,
      SUM(CASE WHEN typeof(${col}) NOT IN ('text', 'blob', 'null') THEN 1 ELSE 0 END) as unknownCount,
      SUM(CASE WHEN typeof(${col}) IN ('text', 'blob') AND COALESCE(${exprs.isValidExpr}, 0) = 0 THEN 1 ELSE 0 END) as invalidCount
    FROM (SELECT ${col} FROM ${resolvedTarget.safeTable} ${baseWhere} LIMIT ${input.sampleSize})
  `;
  const result = await adapter.executeReadQuery(sql, queryParams);

  const row = result.rows?.[0] ?? {};
  const textCount = Number(row["textCount"] ?? 0);
  const jsonbCount = Number(row["jsonbCount"] ?? 0);
  const nullCount = Number(row["nullCount"] ?? 0);
  const unknownCount = Number(row["unknownCount"] ?? 0);
  const invalidCount = Number(row["invalidCount"] ?? 0);
  const total = Number(row["total"] ?? 0);

  const isStrictNonBlobCol = await checkIsStrictNonBlobColumn(
    adapter,
    resolvedTarget.table,
    resolvedTarget.schema,
    col,
  );
  const recommendation = buildStorageRecommendation(
    textCount,
    jsonbCount,
    invalidCount,
    unknownCount,
    isStrictNonBlobCol,
  );

  return {
    success: true,
    jsonbSupported: isJsonbSupported(),
    sampleSize: total,
    formats: {
      text: textCount,
      jsonb: jsonbCount,
      null: nullCount,
      unknown: unknownCount,
      invalid: invalidCount,
    },
    recommendation,
  };
}

async function handleJsonStorageInfo(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonStorageInfoInput;
  try {
    input = await parseJsonStorageInfoParams(adapter, params, isCodeMode);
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
    const { safeColumn: col, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    return await queryJsonStorageMetrics(
      adapter,
      input,
      resolvedTarget,
      col,
      normalizedConditions,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Get storage format info for a JSON column
 */
export function createJsonStorageInfoTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_storage_info",
    description:
      "Analyze storage format of a JSON column (text vs JSONB) and report statistics.",
    group: "json",
    inputSchema: JsonStorageInfoSchema,
    outputSchema: JsonStorageInfoOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Storage Info"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonStorageInfo(adapter, params, context),
  };
}
