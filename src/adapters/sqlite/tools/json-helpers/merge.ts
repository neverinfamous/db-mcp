/**
 * JSON Merge Tool
 *
 * Merge JSON object into existing JSON column using json_patch() or json_set().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonMergeCodeModeValidationSchema,
  JsonMergeOutputSchema,
  JsonMergeSchema,
  JsonMergeValidationSchema,
  preprocessJsonMergeInput,
  type JsonMergeInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import {
  isMapValue,
  isSetValue,
  serializeJson,
} from "./helpers.js";
import {
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  resolveNormalizedConditions,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import {
  checkJsonWriteTargetMetadata,
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "./write-helpers.js";

export function validateNoNullByteKeys(val: unknown, seen = new WeakSet()): void {
  if (val === null || typeof val !== "object" || ArrayBuffer.isView(val)) {
    return;
  }
  if (seen.has(val)) return;
  seen.add(val);
  if (Array.isArray(val)) {
    for (const item of val) validateNoNullByteKeys(item, seen);
    return;
  }
  if (isSetValue(val)) {
    for (const item of val) validateNoNullByteKeys(item, seen);
    return;
  }
  if (isMapValue(val)) {
    for (const [k, v] of val) {
      if (typeof k === "string" && k.includes("\x00")) {
        throw new ValidationError(
          "JSON object keys cannot contain null bytes",
          "INVALID_JSON_PATH",
          { suggestion: "Remove null bytes (\\x00) from JSON object keys." },
        );
      }
      validateNoNullByteKeys(v, seen);
    }
    return;
  }
  for (const [k, v] of Object.entries(val)) {
    if (k.includes("\x00")) {
      throw new ValidationError(
        "JSON object keys cannot contain null bytes",
        "INVALID_JSON_PATH",
        { suggestion: "Remove null bytes (\\x00) from JSON object keys." },
      );
    }
    validateNoNullByteKeys(v, seen);
  }
}

async function parseJsonMergeParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonMergeInput> {
  if (!isCodeMode) {
    return JsonMergeValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonMergeCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const pre = preprocessJsonMergeInput(params, true);
  if (typeof pre === "symbol") {
    return JsonMergeCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  let aliasedParams = unwrapSingleStringFields(preprocessTableParams(pre), [
    "table",
    "column",
  ]);
  aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    aliasedParams,
    "mergeData",
  );
  aliasedParams = resolveConditionsPolymorphism(aliasedParams);
  return JsonMergeCodeModeValidationSchema.parse(aliasedParams);
}

function buildDeepMergeSql(
  safeTable: string,
  safeColumn: string,
  nonEmptyCol: string,
  jsonValidCheck: string,
  versionUpdate: string,
  isStrictBlobColumn: boolean,
  mergeJson: string,
  queryParams: unknown[],
): string {
  if (!isJsonbSupported()) {
    queryParams.push(mergeJson);
    return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE json_patch(COALESCE(${nonEmptyCol}, '{}'), json(?)) END${versionUpdate}`;
  }
  if (isStrictBlobColumn) {
    queryParams.push(mergeJson);
    return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE jsonb_patch(COALESCE(${nonEmptyCol}, jsonb('{}')), json(?)) END${versionUpdate}`;
  }
  queryParams.push(mergeJson, mergeJson);
  return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_patch(COALESCE(${nonEmptyCol}, jsonb('{}')), json(?)) ELSE json_patch(COALESCE(${nonEmptyCol}, '{}'), json(?)) END${versionUpdate}`;
}

function buildShallowMergeSql(
  safeTable: string,
  safeColumn: string,
  nonEmptyCol: string,
  jsonValidCheck: string,
  versionUpdate: string,
  isStrictBlobColumn: boolean,
  mergeData: Record<string, unknown>,
  keys: string[],
  queryParams: unknown[],
): string {
  const isJsonb = isJsonbSupported();
  let setExpr = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE '{}' END`;
  let setExprBlob = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE jsonb('{}') END`;
  const chunkParams: unknown[] = [];

  for (let i = 0; i < keys.length; i += 60) {
    const chunk = keys.slice(i, i + 60);
    setExpr = `json_set(${setExpr}`;
    if (isJsonb) setExprBlob = `jsonb_set(${setExprBlob}`;
    for (const key of chunk) {
      const valJson = serializeJson(mergeData[key]);
      const safeKey = key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      setExpr += `, ?, json(?)`;
      if (isJsonb) setExprBlob += `, ?, json(?)`;
      chunkParams.push(`$."${safeKey}"`, valJson);
    }
    setExpr += `)`;
    if (isJsonb) setExprBlob += `)`;
  }

  if (!isJsonb) {
    queryParams.push(...chunkParams);
    return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExpr} END${versionUpdate}`;
  }
  if (isStrictBlobColumn) {
    queryParams.push(...chunkParams);
    return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExprBlob} END${versionUpdate}`;
  }
  queryParams.push(...chunkParams, ...chunkParams);
  return `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN ${setExprBlob} ELSE ${setExpr} END${versionUpdate}`;
}

function buildMergeSqlStatement(
  input: JsonMergeInput,
  safeTable: string,
  safeColumn: string,
  nonEmptyCol: string,
  jsonValidCheck: string,
  versionUpdate: string,
  isStrictBlobColumn: boolean,
  mergeJson: string,
  queryParams: unknown[],
): string | null {
  if (input.deep) {
    return buildDeepMergeSql(
      safeTable,
      safeColumn,
      nonEmptyCol,
      jsonValidCheck,
      versionUpdate,
      isStrictBlobColumn,
      mergeJson,
      queryParams,
    );
  }
  const keys = Object.keys(input.mergeData).filter(
    (k) => input.mergeData[k] !== undefined,
  );
  if (keys.length === 0 && input.expectedVersion === undefined) {
    return null;
  }
  if (keys.length > 100) {
    throw new ValidationError(
      `Too many keys for shallow merge (${keys.length}). Maximum allowed is 100.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use deep: true to merge larger objects, or update in smaller batches.",
      },
    );
  }
  return buildShallowMergeSql(
    safeTable,
    safeColumn,
    nonEmptyCol,
    jsonValidCheck,
    versionUpdate,
    isStrictBlobColumn,
    input.mergeData,
    keys,
    queryParams,
  );
}

async function buildAndExecuteMergeQuery(
  adapter: SqliteAdapter,
  input: JsonMergeInput,
  safeTable: string,
  safeColumn: string,
  isStrictBlobColumn: boolean,
  whereSql: string,
  whereParams: unknown[],
  mergeJson: string,
): Promise<Record<string, unknown> | ErrorResponse> {
  const queryParams: unknown[] = [];
  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
  const nonEmptyCol = `nullif(nullif(${safeColumn}, ''), X'')`;
  const safeCol = `ifnull(${nonEmptyCol}, '{}')`;
  const useMode9 = await supportsJsonValidMode9(adapter);
  const jsonValidCheck = useMode9
    ? `(json_valid(${safeCol}, 9) = 1)`
    : `(json_valid(${safeCol}) = 1)`;

  const baseSql = buildMergeSqlStatement(
    input,
    safeTable,
    safeColumn,
    nonEmptyCol,
    jsonValidCheck,
    versionUpdate,
    isStrictBlobColumn,
    mergeJson,
    queryParams,
  );
  if (baseSql === null) {
    return {
      success: true,
      message: `No keys to merge into ${input.table}.${input.column}`,
      rowsAffected: 0,
    };
  }

  const sql = `${baseSql} WHERE 1=1${whereSql ? " AND (" + whereSql + ")" : ""}`;
  queryParams.push(...whereParams);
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

  const response: Record<string, unknown> = {
    success: true,
    message: `Merged JSON into ${input.table}.${input.column}`,
    rowsAffected: result.rowsAffected,
  };
  if (result.rowsAffected === 0) {
    response["warning"] =
      "No rows matched the WHERE clause — nothing was merged";
  }
  return response;
}

async function resolveAndValidateMergeTarget(
  adapter: SqliteAdapter,
  input: JsonMergeInput,
  isCodeMode: boolean,
): Promise<{
  resolvedTarget: Awaited<ReturnType<typeof resolveConvenienceTableTarget>>;
  resolvedMainCol: string;
  isStrictBlobColumn: boolean;
}> {
  const resolvedTarget = await resolveConvenienceTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  const rawSafeMainCol = quoteTableColumn(
    input.column,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually merge into _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }
  const resolvedMainCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
    isCodeMode,
  );
  if (resolvedMainCol.toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually merge into _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  const { isStrictBlobColumn } = await checkJsonWriteTargetMetadata(
    adapter,
    resolvedTarget.table,
    resolvedTarget.schema,
    resolvedMainCol,
    "merge",
  );
  return { resolvedTarget, resolvedMainCol, isStrictBlobColumn };
}

async function handleJsonMerge(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonMergeInput;
  try {
    input = await parseJsonMergeParams(adapter, params, isCodeMode);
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

    const { resolvedTarget, resolvedMainCol, isStrictBlobColumn } =
      await resolveAndValidateMergeTarget(adapter, input, isCodeMode);

    if (input.mergeData === undefined) {
      throw new ValidationError(
        "Missing required parameter: mergeData",
        "VALIDATION_ERROR",
        { suggestion: "Provide JSON data to merge." },
      );
    }
    const invalidJsMsg = findInvalidJsonJsValue(input.mergeData);
    if (invalidJsMsg !== null) {
      throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
    }
    validateNoNullByteKeys(input.mergeData);
    const mergeJson = serializeJson(input.mergeData);

    const normalizedConditions = await resolveNormalizedConditions(
      adapter,
      input.table,
      resolvedTarget,
      input.conditions,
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

    return await buildAndExecuteMergeQuery(
      adapter,
      input,
      resolvedTarget.safeTable,
      quoteSingleIdentifier(resolvedMainCol),
      isStrictBlobColumn,
      versionRes.whereSql,
      whereParams,
      mergeJson,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Merge JSON objects
 */
export function createJsonMergeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_merge",
    description: "Merge JSON object into existing JSON column using json_patch().",
    group: "json",
    inputSchema: JsonMergeSchema,
    outputSchema: JsonMergeOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Merge"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonMerge(adapter, params, context),
  };
}
