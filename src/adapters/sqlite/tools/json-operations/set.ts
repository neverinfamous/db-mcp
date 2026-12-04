/**
 * JSON Set Tool
 *
 * Set a value at a JSON path using json_set().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonSetCodeModeValidationSchema,
  JsonSetOutputSchema,
  JsonSetSchema,
  JsonSetValidationSchema,
  preprocessJsonSetInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { validateJsonPath } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { isMapValue, isSetValue, serializeJson } from "../json-helpers/helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
} from "./helpers.js";
import { validateNoNullByteKeys } from "../json-helpers/merge.js";
import {
  mapEntriesToRecord,
  resolveAndValidateJsonMutationTarget,
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "./mutation-helpers.js";

export { validateNoNullByteKeys };

export function validateJsonMutationPath(path: string, toolName: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    const indexExample =
      toolName === "json_remove" ? "$[0] or $[#-1]" : "$[0] or $[#]";
    throw new ValidationError(
      `SQLite ${toolName} does not support wildcard '[*]' paths. Specify a concrete array index like ${indexExample}.`,
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `SQLite ${toolName} does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
    );
  }
  if (toolName === "json_remove" && unquotedPath.includes("[#]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support '[#]' append paths. Use $[#-1] to remove the last element of an array.`,
      "INVALID_JSON_PATH",
    );
  }
}

function coercePathFieldToSets(aliasedParams: unknown): unknown {
  if (!isRecord(aliasedParams)) return aliasedParams;
  let next: Record<string, unknown> = { ...aliasedParams };
  if (isSetValue(next["path"])) {
    next = { ...next, path: Array.from(next["path"]) };
  } else if (isMapValue(next["path"])) {
    next = { ...next, path: mapEntriesToRecord(next["path"]) };
  }
  if (Array.isArray(next["path"])) {
    const pathArr = next["path"];
    if (pathArr.length === 1 && typeof pathArr[0] === "string") {
      next = { ...next, path: pathArr[0] };
    } else if (
      next["sets"] === undefined &&
      pathArr.length > 0 &&
      pathArr.every(
        (item) =>
          isRecord(item) &&
          (typeof item["path"] === "string" || typeof item["jsonPath"] === "string"),
      )
    ) {
      const rest: Record<string, unknown> = { ...next, sets: pathArr };
      delete rest["path"];
      next = rest;
    }
  } else if (isRecord(next["path"]) && next["sets"] === undefined) {
    const rest: Record<string, unknown> = { ...next, sets: next["path"] };
    delete rest["path"];
    next = rest;
  } else if (
    typeof next["path"] === "string" &&
    next["sets"] === undefined &&
    next["value"] === undefined
  ) {
    const trimmedPath = next["path"].trim();
    if (
      (trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) ||
      (trimmedPath.startsWith("{") && trimmedPath.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmedPath);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          const rest: Record<string, unknown> = { ...next, sets: parsed };
          delete rest["path"];
          next = rest;
        }
      } catch {
        // Fall through to Zod validation
      }
    }
  }
  return unwrapSinglePathParam(next);
}

type JsonSetInput = ReturnType<typeof JsonSetValidationSchema.parse>;

async function parseJsonSetParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonSetInput> {
  if (!isCodeMode) {
    return JsonSetValidationSchema.parse(params);
  }
  const pre = preprocessJsonSetInput(params, true);
  if (typeof pre === "symbol") {
    return JsonSetCodeModeValidationSchema.parse(pre);
  }
  let aliasedParams = await resolveAttachedSchemaPositionalShift(
    adapter,
    resolveConditionsPolymorphism(pre),
    "path",
  );
  aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    aliasedParams,
    "sets",
  );
  aliasedParams = unwrapSingleStringFields(aliasedParams, ["table", "column"]);
  aliasedParams = coercePathFieldToSets(aliasedParams);
  aliasedParams = resolveConditionsPolymorphism(aliasedParams);
  return JsonSetCodeModeValidationSchema.parse(aliasedParams);
}

function validateAndSerializeSets(
  input: JsonSetInput,
): { path: string; jsonValue: string }[] {
  const sets: { path: string; value: unknown }[] = [];
  if (input.path !== undefined && input.value !== undefined) {
    sets.push({ path: input.path, value: input.value });
  }
  if (input.sets && input.sets.length > 0) {
    sets.push(...input.sets);
  }
  if (sets.length === 0) {
    throw new ValidationError(
      "Must provide path/value or sets array",
      "VALIDATION_ERROR",
    );
  }
  return sets.map((s) => {
    validateJsonMutationPath(s.path, "json_set");
    const invalidJsMsg = findInvalidJsonJsValue(s.value);
    if (invalidJsMsg !== null) {
      throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
    }
    validateNoNullByteKeys(s.value);
    return { path: s.path, jsonValue: serializeJson(s.value) };
  });
}

async function executeJsonSetWrite(
  adapter: SqliteAdapter,
  input: JsonSetInput,
  safeTable: string,
  safeColumn: string,
  isStrictBlobColumn: boolean,
  whereSql: string,
  whereParams: unknown[],
  serializedSets: { path: string; jsonValue: string }[],
): Promise<Record<string, unknown> | ErrorResponse> {
  const firstPath = serializedSets[0]?.path ?? "$";
  const defaultJson = firstPath.startsWith("$[") ? "[]" : "{}";
  const safeCol = `ifnull(nullif(nullif(${safeColumn}, ''), X''), '${defaultJson}')`;
  const useMode9 = await supportsJsonValidMode9(adapter);
  const jsonValidCheck = useMode9
    ? `(json_valid(${safeCol}, 9) = 1)`
    : `(json_valid(${safeCol}) = 1)`;

  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
  let setExpr = safeCol;
  let setExprBlob = safeCol;
  const setParams: unknown[] = [];
  for (let i = 0; i < serializedSets.length; i += 60) {
    const chunk = serializedSets.slice(i, i + 60);
    const placeholders = chunk.map(() => "?, json(?)").join(", ");
    setExpr = `json_set(${setExpr}, ${placeholders})`;
    setExprBlob = `jsonb_set(${setExprBlob}, ${placeholders})`;
    for (const s of chunk) {
      setParams.push(s.path, s.jsonValue);
    }
  }

  const queryParams: unknown[] = [];
  let sql: string;
  if (isJsonbSupported()) {
    sql = isStrictBlobColumn
      ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExprBlob} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`
      : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN ${setExprBlob} ELSE ${setExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
    queryParams.push(
      ...setParams,
      ...(isStrictBlobColumn ? [] : setParams),
      ...whereParams,
    );
  } else {
    sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
    queryParams.push(...setParams, ...whereParams);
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
    message: `Set value(s) at ${serializedSets.map((s) => s.path).join(", ")} in ${safeTable}.${safeColumn}`,
    rowsAffected: result.rowsAffected,
    ...(result.rowsAffected === 0
      ? { warning: "No rows matched the WHERE clause — no changes were made" }
      : {}),
  };
}

async function handleJsonSet(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonSetInput;
  try {
    input = await parseJsonSetParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const serializedSets = validateAndSerializeSets(input);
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

    return await executeJsonSetWrite(
      adapter,
      input,
      resolvedTarget.safeTable,
      safeColumn,
      isStrictBlobColumn,
      versionRes.whereSql,
      whereParams,
      serializedSets,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Set value in JSON
 */
export function createJsonSetTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_set",
    description:
      "Set a value at a JSON path using json_set(). Creates path if it does not exist.",
    group: "json",
    inputSchema: JsonSetSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Set"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonSet(adapter, params, context),
  };
}
