/**
 * JSON Update Tool
 *
 * Update a value at a specific JSON path using json_replace().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonUpdateCodeModeValidationSchema,
  JsonUpdateOutputSchema,
  JsonUpdateSchema,
  JsonUpdateValidationSchema,
  preprocessJsonUpdateInput,
  type JsonUpdateInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { serializeJson } from "./helpers.js";
import {
  findInvalidJsonJsValue,
  isRowidAlias,
  resolveAttachedSchemaPositionalShift,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import { validateNoNullByteKeys } from "./merge.js";
import {
  checkJsonWriteTargetMetadata,
  resolveExpectedVersionWhere,
  supportsJsonValidMode9,
} from "./write-helpers.js";

export function validateJsonUpdatePath(path: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_update does not support wildcard '[*]' paths. Specify a concrete array index like $[0] or $[#-1].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_update does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_update only updates existing paths and does not support '[#]' append paths. Use $[#-1] to update the last element, or sqlite_json_array_append to append.",
      "INVALID_JSON_PATH",
    );
  }
}

const UPDATE_ALIAS_MAP = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  jsonColumn: "column",
  dataColumn: "column",
  jsonPath: "path",
  paths: "path",
  targetPath: "path",
  objectPath: "path",
  arrayPath: "path",
  newValue: "value",
  data: "value",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  version: "expectedVersion",
} as const;

async function parseJsonUpdateParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonUpdateInput> {
  if (!isCodeMode) {
    return JsonUpdateValidationSchema.parse(params);
  }
  const pre = preprocessJsonUpdateInput(params, true);
  if (typeof pre === "symbol") {
    return JsonUpdateCodeModeValidationSchema.parse(pre);
  }
  let aliasedParams = unwrapSingleStringFields(
    preprocessTableParams(
      resolveConditionsPolymorphism(resolveAliases(pre, UPDATE_ALIAS_MAP)),
    ),
    ["table", "column"],
  );
  aliasedParams = unwrapSinglePathParam(aliasedParams);
  aliasedParams = await resolveAttachedSchemaPositionalShift(
    adapter,
    aliasedParams,
    "path",
  );
  aliasedParams = await resolveDottedTableColumnParam(adapter, aliasedParams);
  aliasedParams = resolveConditionsPolymorphism(aliasedParams);
  return JsonUpdateCodeModeValidationSchema.parse(aliasedParams);
}

async function resolveUpdateConditionColumn(
  adapter: SqliteAdapter,
  tableName: string,
  target: { table: string; schema: string; safeTable: string },
  condColumn: string,
  resolvedColMap: Map<string, string>,
  isCodeMode: boolean,
): Promise<void> {
  quoteTableColumn(condColumn, target.table, target.schema);
  try {
    const resolvedCondCol = await validateColumnExists(
      adapter,
      tableName,
      condColumn,
      isCodeMode,
    );
    resolvedColMap.set(condColumn, resolvedCondCol);
  } catch (colErr: unknown) {
    if (!isRowidAlias(condColumn, target.table, target.schema)) {
      throw colErr;
    }
    try {
      const safeRowidCol = quoteTableColumn(
        condColumn,
        target.table,
        target.schema,
      );
      await adapter.executeReadQuery(
        `SELECT ${safeRowidCol} FROM ${target.safeTable} LIMIT 0`,
      );
    } catch {
      throw colErr;
    }
  }
}

async function resolveUpdateWhereClause(
  adapter: SqliteAdapter,
  input: JsonUpdateInput,
  resolvedTarget: { table: string; schema: string; safeTable: string },
  isCodeMode: boolean,
): Promise<{
  whereSql: string;
  whereParams: unknown[];
  conflictError: ErrorResponse | null;
}> {
  const resolvedColMap = new Map<string, string>();
  const nonExprConditions = (input.conditions ?? []).filter(
    (c) => !c.isExpression,
  );
  await nonExprConditions.reduce<Promise<void>>(
    (chain, cond) =>
      chain.then(() =>
        resolveUpdateConditionColumn(
          adapter,
          input.table,
          resolvedTarget,
          cond.column,
          resolvedColMap,
          isCodeMode,
        ),
      ),
    Promise.resolve(),
  );

  const normalizedConditions = input.conditions
    ? normalizeConvenienceConditions(
        input.conditions,
        resolvedTarget.table,
        resolvedColMap,
        resolvedTarget.schema,
      )
    : undefined;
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
  return {
    whereSql: versionRes.whereSql,
    whereParams,
    conflictError: versionRes.conflictError,
  };
}

async function executeJsonUpdateQuery(
  adapter: SqliteAdapter,
  input: JsonUpdateInput,
  safeTable: string,
  safeColumn: string,
  whereSql: string,
  whereParams: unknown[],
  valueJson: string,
): Promise<Record<string, unknown> | ErrorResponse> {
  const queryParams: unknown[] = [];
  const useMode9 = await supportsJsonValidMode9(adapter);
  const jsonValidCheck = useMode9
    ? `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`
    : `COALESCE(json_valid(${safeColumn}), 0) = 1`;

  const pathExistsExpr = `(CASE WHEN ${jsonValidCheck} THEN json_type(${safeColumn}, ?) ELSE NULL END IS NOT NULL)`;
  const fullWhere = whereSql
    ? `(${whereSql}) AND ${pathExistsExpr}`
    : pathExistsExpr;
  const versionUpdate =
    input.expectedVersion !== undefined ? ", _version = _version + 1" : "";

  let sql: string;
  if (isJsonbSupported()) {
    sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_replace(${safeColumn}, ?, json(?)) ELSE json_replace(${safeColumn}, ?, json(?)) END${versionUpdate} WHERE ${fullWhere}`;
    queryParams.push(
      input.path,
      valueJson,
      input.path,
      valueJson,
      ...whereParams,
      input.path,
    );
  } else {
    sql = `UPDATE ${safeTable} SET ${safeColumn} = json_replace(${safeColumn}, ?, json(?))${versionUpdate} WHERE ${fullWhere}`;
    queryParams.push(input.path, valueJson, ...whereParams, input.path);
  }

  const result = await adapter.executeWriteQuery(sql, queryParams);
  if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
    return formatHandlerError(
      new ConflictError(
        `Version conflict, row not found, or JSON path '${input.path}' does not exist. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
        "CONFLICT_ERROR",
        {
          conflictType: "version_mismatch_or_not_found_or_path_missing",
          suggestion:
            "Verify the row exists, the version matches, and the JSON path exists.",
        },
      ),
    );
  }

  const response: Record<string, unknown> = {
    success: true,
    message: `Updated ${input.path} in ${input.table}.${input.column}`,
    rowsAffected: result.rowsAffected,
  };
  if (result.rowsAffected === 0) {
    response["warning"] =
      "No rows matched the WHERE clause — nothing was updated";
  }
  return response;
}

async function resolveAndValidateUpdateTarget(
  adapter: SqliteAdapter,
  input: JsonUpdateInput,
  isCodeMode: boolean,
): Promise<{
  resolvedTarget: Awaited<ReturnType<typeof resolveConvenienceTableTarget>>;
  resolvedMainCol: string;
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
      "Cannot manually update _version column. It is managed automatically by OCC triggers.",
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
      "Cannot manually update _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }

  await checkJsonWriteTargetMetadata(
    adapter,
    resolvedTarget.table,
    resolvedTarget.schema,
    resolvedMainCol,
    "update",
  );
  return { resolvedTarget, resolvedMainCol };
}

async function handleJsonUpdate(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonUpdateInput;
  try {
    input = await parseJsonUpdateParams(adapter, params, isCodeMode);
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

    const { resolvedTarget, resolvedMainCol } =
      await resolveAndValidateUpdateTarget(adapter, input, isCodeMode);

    validateJsonUpdatePath(input.path);
    if (input.value === undefined) {
      throw new ValidationError(
        "Missing required parameter: value",
        "VALIDATION_ERROR",
        { suggestion: "Provide a value to update." },
      );
    }
    const invalidJsMsg = findInvalidJsonJsValue(input.value);
    if (invalidJsMsg !== null) {
      throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
    }
    validateNoNullByteKeys(input.value);
    const valueJson = serializeJson(input.value);

    const whereRes = await resolveUpdateWhereClause(
      adapter,
      input,
      resolvedTarget,
      isCodeMode,
    );
    if (whereRes.conflictError) return whereRes.conflictError;

    return await executeJsonUpdateQuery(
      adapter,
      input,
      resolvedTarget.safeTable,
      quoteSingleIdentifier(resolvedMainCol),
      whereRes.whereSql,
      whereRes.whereParams,
      valueJson,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Update JSON value at a specific path
 */
export function createJsonUpdateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_update",
    description:
      "Update a value at a specific JSON path using json_replace(). Only updates if the key already exists.",
    group: "json",
    inputSchema: JsonUpdateSchema,
    outputSchema: JsonUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Update"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonUpdate(adapter, params, context),
  };
}
