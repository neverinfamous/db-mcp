/**
 * JSON Aggregation Tools
 *
 * Group-array and group-object tools using json_group_array() and json_group_object().
 */

import {
  buildWhereClause,
  getWhereClause,
} from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonGroupArrayCodeModeValidationSchema,
  JsonGroupArrayOutputSchema,
  JsonGroupArraySchema,
  JsonGroupArrayValidationSchema,
  preprocessJsonGroupArrayInput,
  unwrapCleanJsonTupleOrMap,
  type JsonGroupArrayInput,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  isRowidAlias,
  resolveNormalizedConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveColumnOrExpression,
  resolveUnshadowedImplicitRowidCols,
  resolveGroupArrayTableAndColumns,
} from "./aggregation-helpers.js";

export { createJsonGroupObjectTool } from "./group-object.js";

async function parseGroupArrayParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonGroupArrayInput> {
  if (!isCodeMode) {
    return JsonGroupArrayValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonGroupArrayCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "groupArray",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonGroupArrayCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = preprocessJsonGroupArrayInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonGroupArrayCodeModeValidationSchema.parse(pre);
  }
  const aliasedParams = await resolveGroupArrayTableAndColumns(adapter, pre);
  return JsonGroupArrayCodeModeValidationSchema.parse(aliasedParams);
}

function buildGroupArraySqlQuery(
  safeTable: string,
  rowidCols: string[],
  normalizedConditions: JsonGroupArrayInput["conditions"],
  input: JsonGroupArrayInput,
  valCol: string,
  subqueryAlias: string,
  groupByCol: string | undefined,
  safeGroupSelectExpr: string | undefined,
  collectWhereParams: boolean,
): { sql: string; queryParams: unknown[] } {
  const queryParams: unknown[] = [];
  let innerSql =
    rowidCols.length > 0
      ? `SELECT ${rowidCols.join(", ")}, * FROM ${safeTable}`
      : `SELECT * FROM ${safeTable}`;
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      innerSql += ` WHERE ${whereSql}`;
      if (collectWhereParams) queryParams.push(...whereParams);
    }
  }
  innerSql +=
    input.offset > 0
      ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
      : ` LIMIT ${input.limit}`;

  const sql =
    groupByCol !== undefined && safeGroupSelectExpr !== undefined
      ? `SELECT ${safeGroupSelectExpr}, json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`
      : `SELECT json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias}`;
  return { sql, queryParams };
}

function isRowidColumnNotFoundError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "COLUMN_NOT_FOUND" &&
    "message" in error &&
    typeof error.message === "string" &&
    /\b(rowid|_rowid_|oid)\b/i.test(error.message)
  );
}

async function executeGroupArrayQueryWithFallback(
  adapter: SqliteAdapter,
  safeTable: string,
  resolvedTarget: { table: string; schema: string },
  rowidCols: string[],
  normalizedConditions: JsonGroupArrayInput["conditions"],
  input: JsonGroupArrayInput,
  valCol: string,
  subqueryAlias: string,
  groupByCol: string | undefined,
  safeGroupSelectExpr: string | undefined,
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  const { sql, queryParams } = buildGroupArraySqlQuery(
    safeTable,
    rowidCols,
    normalizedConditions,
    input,
    valCol,
    subqueryAlias,
    groupByCol,
    safeGroupSelectExpr,
    true,
  );
  try {
    return await adapter.executeReadQuery(sql, queryParams);
  } catch (error: unknown) {
    const canFallback =
      rowidCols.length > 0 &&
      isRowidColumnNotFoundError(error) &&
      !isRowidAlias(input.valueColumn, resolvedTarget.table, resolvedTarget.schema) &&
      (input.groupByColumn === undefined ||
        !isRowidAlias(
          input.groupByColumn,
          resolvedTarget.table,
          resolvedTarget.schema,
        ));
    if (!canFallback) throw error;
    const { sql: fallbackSql } = buildGroupArraySqlQuery(
      safeTable,
      [],
      normalizedConditions,
      input,
      valCol,
      subqueryAlias,
      groupByCol,
      safeGroupSelectExpr,
      false,
    );
    return adapter.executeReadQuery(fallbackSql, queryParams);
  }
}

function parseGroupArrayRows(
  rows: Record<string, unknown>[] | undefined,
  groupAlias: string | undefined,
): Record<string, unknown>[] {
  const groupAliasKey =
    groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
  return (
    rows?.map((row) => {
      const parsedRow: Record<string, unknown> = { ...row };
      if (Object.hasOwn(parsedRow, "array_result")) {
        parsedRow["array_result"] = parseJsonValue(parsedRow["array_result"]);
      }
      if (groupAliasKey && Object.hasOwn(parsedRow, groupAliasKey)) {
        const gv = parsedRow[groupAliasKey];
        if (gv instanceof Buffer || gv instanceof Uint8Array) {
          throw new ValidationError(
            "JSONB blob cannot be parsed directly. Use json() in SQL query.",
            "JSON_PARSE_ERROR",
          );
        }
      }
      return parsedRow;
    }) ?? []
  );
}

async function resolveGroupByForArray(
  adapter: SqliteAdapter,
  input: JsonGroupArrayInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  isCodeMode: boolean,
): Promise<{ groupByCol: string | undefined; groupAlias: string | undefined }> {
  if (!input.groupByColumn) {
    return { groupByCol: undefined, groupAlias: undefined };
  }
  const groupByCol = await resolveColumnOrExpression(
    adapter,
    input.table,
    resolvedTarget.table,
    input.groupByColumn,
    resolvedTarget.safeTable,
    input.allowExpressions,
    "groupByColumn",
    resolvedTarget.schema,
    isCodeMode,
  );
  const groupAlias =
    input.allowExpressions ||
    groupByCol === '"array_result"' ||
    groupByCol === '"object_result"'
      ? '"group_val"'
      : groupByCol;
  return { groupByCol, groupAlias };
}

async function executeJsonGroupArray(
  adapter: SqliteAdapter,
  input: JsonGroupArrayInput,
  isCodeMode: boolean,
): Promise<Record<string, unknown> | ErrorResponse> {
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
  const safeTable = resolvedTarget.safeTable;
  const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

  // Validate as identifier unless allowExpressions is true
  // Build inner query to apply limit BEFORE aggregation to prevent massive payloads/OOM
  const valCol = await resolveColumnOrExpression(
    adapter,
    input.table,
    resolvedTarget.table,
    input.valueColumn,
    safeTable,
    input.allowExpressions,
    "valueColumn",
    resolvedTarget.schema,
    isCodeMode,
  );

  const { groupByCol, groupAlias } = await resolveGroupByForArray(
    adapter,
    input,
    resolvedTarget,
    isCodeMode,
  );

  const normalizedConditions = await resolveNormalizedConditions(
    adapter,
    input.table,
    resolvedTarget,
    input.conditions,
    isCodeMode,
  );
  const rowidCols = await resolveUnshadowedImplicitRowidCols(
    adapter,
    resolvedTarget,
    input.allowExpressions,
    [valCol, groupByCol],
  );
  const safeGroupSelectExpr =
    groupByCol !== undefined && groupAlias !== undefined
      ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
      : undefined;

  const result = await executeGroupArrayQueryWithFallback(
    adapter,
    safeTable,
    resolvedTarget,
    rowidCols,
    normalizedConditions,
    input,
    valCol,
    subqueryAlias,
    groupByCol,
    safeGroupSelectExpr,
  );

  const parsedRows = parseGroupArrayRows(result.rows, groupAlias);
  return {
    success: true,
    rowCount: parsedRows.length,
    rows: parsedRows,
  };
}

async function handleJsonGroupArray(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonGroupArrayInput;
  try {
    input = await parseGroupArrayParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
  try {
    return await executeJsonGroupArray(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Aggregate values into JSON array
 */
export function createJsonGroupArrayTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_array",
    description:
      "Aggregate column values into a JSON array using json_group_array().",
    group: "json",
    inputSchema: JsonGroupArraySchema,
    outputSchema: JsonGroupArrayOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Array"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonGroupArray(adapter, params, context),
  };
}
