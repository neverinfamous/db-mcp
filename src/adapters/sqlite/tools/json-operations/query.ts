/**
 * JSON Query and Aggregation Tools
 *
 * Array append, keys, each/tree, group-array, group-object.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  JsonKeysOutputSchema,
  JsonEachOutputSchema,
  JsonKeysSchema,
  JsonEachSchema,
  type JsonEachInput,
  type JsonKeysInput,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  validateJsonKeysPath,
  validateJsonEachPath,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import {
  executeJsonEachWithRowidFallback,
  parseJsonEachElements,
  parseJsonEachParams,
  parseJsonKeysParams,
  resolveEachInnerRowidSelect,
  resolveQueryJsonValidCond,
} from "./query-helpers.js";

async function handleJsonKeys(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonKeysInput;
  try {
    input = await parseJsonKeysParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const path = input.path ?? "$";
    validateJsonKeysPath(path);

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
    const { safeColumn, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    const jsonValidCond = await resolveQueryJsonValidCond(adapter, safeColumn);
    const queryParams: unknown[] = [];
    let whereFilter = jsonValidCond;
    if (normalizedConditions || input.whereClause) {
      const { sql: whereSql, params: whereParams } = buildWhereClause(
        normalizedConditions,
        getWhereClause(input),
      );
      if (whereSql !== "") {
        whereFilter = `(${whereSql}) AND ${jsonValidCond}`;
        queryParams.push(...whereParams);
      }
    }

    const sql = `SELECT DISTINCT json_each.key FROM (SELECT ${safeColumn} FROM ${resolvedTarget.safeTable} WHERE ${whereFilter} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer') LIMIT ? OFFSET ?`;
    queryParams.push(path, input.limit, input.offset);

    const result = await adapter.executeReadQuery(sql, queryParams);
    const keys = result.rows?.map((r) => r["key"]) ?? [];

    return { success: true, rowCount: keys.length, keys };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createJsonKeysTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_keys",
    description:
      "Get the distinct keys of JSON objects at the specified path (returns unique keys across all matching rows).",
    group: "json",
    inputSchema: JsonKeysSchema,
    outputSchema: JsonKeysOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Keys"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonKeys(adapter, params, context),
  };
}

async function handleJsonEach(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonEachInput;
  try {
    input = await parseJsonEachParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const path = input.path ?? "$";
    validateJsonEachPath(path);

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
    const { safeColumn, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    const jsonValidCond = await resolveQueryJsonValidCond(adapter, safeColumn);
    const limitClause =
      input.offset > 0
        ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
        : ` LIMIT ${input.limit}`;
    const safeEachValueExpr = `CASE WHEN je.type = 'integer' AND (je.value > 9007199254740991 OR je.value < -9007199254740991) THEN COALESCE(t.${safeColumn} -> je.fullkey, CAST(je.value AS TEXT)) ELSE je.value END as value`;
    const innerRowidSelectExpr = await resolveEachInnerRowidSelect(
      adapter,
      resolvedTarget,
    );
    const outerRowidSelectExpr = `CASE WHEN typeof(t.__mcp_rowid__) = 'integer' AND (t.__mcp_rowid__ > 9007199254740991 OR t.__mcp_rowid__ < -9007199254740991) THEN CAST(t.__mcp_rowid__ AS TEXT) ELSE t.__mcp_rowid__ END as row_id`;

    const rows = await executeJsonEachWithRowidFallback(adapter, {
      safeTable: resolvedTarget.safeTable,
      safeColumn,
      normalizedConditions,
      input,
      path,
      jsonValidCond,
      innerRowidSelectExpr,
      outerRowidSelectExpr,
      safeEachValueExpr,
      limitClause,
    });
    const parsedElements = parseJsonEachElements(rows);

    return {
      success: true,
      rowCount: parsedElements.length,
      elements: parsedElements,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Expand JSON to rows
 */
export function createJsonEachTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_each",
    description: "Expand a JSON array or object into rows using json_each().",
    group: "json",
    inputSchema: JsonEachSchema,
    outputSchema: JsonEachOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Each"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonEach(adapter, params, context),
  };
}

export {
  createJsonGroupArrayTool,
  createJsonGroupObjectTool,
} from "./aggregation.js";
