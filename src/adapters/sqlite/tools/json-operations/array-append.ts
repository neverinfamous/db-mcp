/**
 * JSON Array Append Tool
 *
 * Append a value to a JSON array using json_insert().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonSetOutputSchema,
  JsonArrayAppendCodeModeValidationSchema,
  JsonArrayAppendSchema,
  JsonArrayAppendValidationSchema,
  preprocessJsonArrayAppendInput,
  unwrapCleanJsonTupleOrMap,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { validateJsonPath } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { serializeJson } from "../json-helpers/helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  findInvalidJsonJsValue,
  unwrapJsonTupleOrMapParams,
  unwrapSinglePathParam,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
} from "./helpers.js";
import { validateNoNullByteKeys } from "./set.js";
import {
  resolveAndValidateJsonMutationTarget,
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "./mutation-helpers.js";

export function validateJsonArrayAppendPath(path: string): string {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_array_append does not support wildcard '[*]' paths. Specify a concrete array path like $ or $.tags.",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_array_append does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  let cleanPath = path;
  if (path.endsWith("[#]")) {
    cleanPath = path.slice(0, -3);
    if (cleanPath === "") cleanPath = "$";
  }
  const unquotedClean = cleanPath.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedClean.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_array_append does not support '[#]' in intermediate path segments. Specify a concrete array index like $[0] or $[#-1].",
      "INVALID_JSON_PATH",
    );
  }
  return cleanPath;
}

type JsonArrayAppendInput = ReturnType<
  typeof JsonArrayAppendValidationSchema.parse
>;

async function parseJsonArrayAppendParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonArrayAppendInput> {
  if (!isCodeMode) {
    return JsonArrayAppendValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonArrayAppendCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "arrayAppend",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonArrayAppendCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = preprocessJsonArrayAppendInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonArrayAppendCodeModeValidationSchema.parse(pre);
  }
  let aliasedParams = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "path",
  );
  aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    aliasedParams,
    "value",
  );
  aliasedParams = unwrapSinglePathParam(aliasedParams);
  return JsonArrayAppendCodeModeValidationSchema.parse(aliasedParams);
}

async function executeArrayAppendWrite(
  adapter: SqliteAdapter,
  input: JsonArrayAppendInput,
  safeTable: string,
  safeColumn: string,
  isStrictBlobColumn: boolean,
  whereSql: string,
  whereParams: unknown[],
  path: string,
  cleanPath: string,
  valueJson: string,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isArrayPath = cleanPath.startsWith("$[") || cleanPath === "$";
  const defaultObj = isArrayPath ? "[]" : "{}";
  const safeCol = `ifnull(nullif(nullif(${safeColumn}, ''), X''), '${defaultObj}')`;
  const useMode9 = await supportsJsonValidMode9(adapter);
  const jsonValidCheck = useMode9
    ? `(json_valid(${safeCol}, 9) = 1)`
    : `(json_valid(${safeCol}) = 1)`;

  const arrayPath = cleanPath === "$" ? "$[#]" : `${cleanPath}[#]`;
  const checkSql = `SELECT count(*) as count FROM (SELECT ${safeColumn} FROM ${safeTable}${whereSql ? " WHERE " + whereSql : ""} LIMIT -1 OFFSET 0) WHERE COALESCE(${jsonValidCheck}, 0) = 1 AND COALESCE(json_type(json_insert(${safeCol}, ?, json('null')), ?), '') != 'array'`;
  const checkResult = await adapter.executeReadQuery(checkSql, [
    ...whereParams,
    arrayPath,
    cleanPath,
  ]);
  const mismatchCount = checkResult.rows?.[0]?.["count"];
  if (typeof mismatchCount === "number" && mismatchCount > 0) {
    throw new ValidationError(
      `Target path ${cleanPath} is not an array in one or more matching rows`,
      "VALIDATION_ERROR",
      {
        suggestion: "Ensure the path points to a JSON array or does not exist.",
      },
    );
  }

  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
  const finalWhere = whereSql ? ` WHERE (${whereSql})` : ``;
  const queryParams: unknown[] = [];
  let sql: string;
  if (isJsonbSupported()) {
    sql = isStrictBlobColumn
      ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE jsonb_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`
      : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_insert(${safeCol}, ?, json(?)) ELSE json_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`;
    queryParams.push(
      arrayPath,
      valueJson,
      ...(isStrictBlobColumn ? [] : [arrayPath, valueJson]),
      ...whereParams,
    );
  } else {
    sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE json_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`;
    queryParams.push(arrayPath, valueJson, ...whereParams);
  }

  const result = await adapter.executeWriteQuery(sql, queryParams);
  if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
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
    message: `Appended to ${path} in ${safeTable}.${safeColumn}`,
    rowsAffected: result.rowsAffected,
    ...(result.rowsAffected === 0
      ? { warning: "No rows matched the WHERE clause — no changes were made" }
      : {}),
  };
}

async function handleJsonArrayAppend(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonArrayAppendInput;
  try {
    input = await parseJsonArrayAppendParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const path = input.path ?? "$";
    const cleanPath = validateJsonArrayAppendPath(path);
    if (input.value === undefined) {
      throw new ValidationError(
        "Missing required parameter: value",
        "VALIDATION_ERROR",
        { suggestion: "Provide a value to append." },
      );
    }
    const invalidJsMsg = findInvalidJsonJsValue(input.value);
    if (invalidJsMsg !== null) {
      throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
    }
    validateNoNullByteKeys(input.value);
    const valueJson = serializeJson(input.value);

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
    const { safeColumn, normalizedConditions, isStrictBlobColumn } =
      await resolveAndValidateJsonMutationTarget(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        "modify",
        isCodeMode,
      );

    const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    const versionRes = await resolveExpectedVersionWhere(
      adapter,
      input.table,
      input.expectedVersion,
      whereSqlBuilder,
      whereParams,
      isCodeMode,
      resolvedTarget,
    );
    if (versionRes.conflictError) return versionRes.conflictError;

    return await executeArrayAppendWrite(
      adapter,
      input,
      resolvedTarget.safeTable,
      safeColumn,
      isStrictBlobColumn,
      versionRes.whereSql,
      whereParams,
      path,
      cleanPath,
      valueJson,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Append to JSON array
 */
export function createJsonArrayAppendTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_append",
    description: "Append a value to a JSON array using json_insert().",
    group: "json",
    inputSchema: JsonArrayAppendSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Array Append"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonArrayAppend(adapter, params, context),
  };
}
