/**
 * JSON Remove Tool
 *
 * Remove a value at a JSON path using json_remove().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonRemoveCodeModeValidationSchema,
  JsonRemoveOutputSchema,
  JsonRemoveSchema,
  JsonRemoveValidationSchema,
  preprocessJsonRemoveInput,
  splitTopLevelCommaPaths,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  resolveConditionsPolymorphism,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
} from "./helpers.js";
import { validateJsonMutationPath } from "./set.js";
import {
  resolveAndValidateJsonMutationTarget,
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "./mutation-helpers.js";

type JsonRemoveInput = ReturnType<typeof JsonRemoveValidationSchema.parse>;

async function parseJsonRemoveParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonRemoveInput> {
  if (!isCodeMode) {
    return JsonRemoveValidationSchema.parse(params);
  }
  const pre = preprocessJsonRemoveInput(params, true);
  if (typeof pre === "symbol") {
    return JsonRemoveCodeModeValidationSchema.parse(pre);
  }
  let aliasedParams = await resolveAttachedSchemaPositionalShift(
    adapter,
    resolveConditionsPolymorphism(pre),
    "path",
  );
  aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    aliasedParams,
    "paths",
  );
  aliasedParams = unwrapSingleStringFields(aliasedParams, ["table", "column"]);
  aliasedParams = resolveConditionsPolymorphism(aliasedParams);
  return JsonRemoveCodeModeValidationSchema.parse(aliasedParams);
}

function collectRemovePaths(
  input: JsonRemoveInput,
  isCodeMode: boolean,
): string[] {
  const paths: string[] = [];
  if (input.path !== undefined) {
    const trimmedPath = input.path.trim();
    let expanded = false;
    if (isCodeMode && trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmedPath);
        if (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every((p) => typeof p === "string")
        ) {
          paths.push(
            ...parsed.map((p: string) => (p.trim().startsWith("$") ? p.trim() : p)),
          );
          expanded = true;
        }
      } catch {
        // Fall through to single path string
      }
    } else if (isCodeMode && trimmedPath.includes(",")) {
      const parts = splitTopLevelCommaPaths(trimmedPath);
      if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
        paths.push(...parts);
        expanded = true;
      }
    }
    if (!expanded) {
      paths.push(trimmedPath.startsWith("$") ? trimmedPath : input.path);
    }
  }
  if (input.paths && input.paths.length > 0) {
    paths.push(...input.paths);
  }
  if (paths.length === 0) {
    throw new ValidationError("Must provide path or paths array", "VALIDATION_ERROR");
  }
  paths.forEach((p) => validateJsonMutationPath(p, "json_remove"));
  return paths;
}

async function executeJsonRemoveWrite(
  adapter: SqliteAdapter,
  input: JsonRemoveInput,
  safeTable: string,
  safeColumn: string,
  isStrictBlobColumn: boolean,
  whereSql: string,
  whereParams: unknown[],
  paths: string[],
): Promise<Record<string, unknown> | ErrorResponse> {
  const safeCol = `nullif(nullif(${safeColumn}, ''), X'')`;
  const useMode9 = await supportsJsonValidMode9(adapter);
  const jsonValidCheck = useMode9
    ? `(json_valid(${safeCol}, 9) = 1)`
    : `(json_valid(${safeCol}) = 1)`;

  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
  let removeExpr = safeCol;
  let removeExprBlob = safeCol;
  const removeParams: unknown[] = [];
  for (let i = 0; i < paths.length; i += 100) {
    const chunk = paths.slice(i, i + 100);
    const placeholders = chunk.map(() => "?").join(", ");
    removeExpr = `json_remove(${removeExpr}, ${placeholders})`;
    removeExprBlob = `jsonb_remove(${removeExprBlob}, ${placeholders})`;
    removeParams.push(...chunk);
  }

  const queryParams: unknown[] = [];
  let sql: string;
  if (isJsonbSupported()) {
    sql = isStrictBlobColumn
      ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${removeExprBlob} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`
      : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' THEN ${removeExprBlob} ELSE ${removeExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
    queryParams.push(
      ...removeParams,
      ...(isStrictBlobColumn ? [] : removeParams),
      ...whereParams,
    );
  } else {
    sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${removeExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
    queryParams.push(...removeParams, ...whereParams);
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
    message: `Removed value(s) at ${paths.join(", ")} from ${safeTable}.${safeColumn}`,
    rowsAffected: result.rowsAffected,
    ...(result.rowsAffected === 0
      ? { warning: "No rows matched the WHERE clause — no changes were made" }
      : {}),
  };
}

async function handleJsonRemove(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonRemoveInput;
  try {
    input = await parseJsonRemoveParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const paths = collectRemovePaths(input, isCodeMode);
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
        "remove",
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

    return await executeJsonRemoveWrite(
      adapter,
      input,
      resolvedTarget.safeTable,
      safeColumn,
      isStrictBlobColumn,
      versionRes.whereSql,
      whereParams,
      paths,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Remove value from JSON
 */
export function createJsonRemoveTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_remove",
    description: "Remove a value at a JSON path using json_remove().",
    group: "json",
    inputSchema: JsonRemoveSchema,
    outputSchema: JsonRemoveOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Remove"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonRemove(adapter, params, context),
  };
}
