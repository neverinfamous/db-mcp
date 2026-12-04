/**
 * JSON Group Object Tool
 *
 * Aggregate key-value pairs into a JSON object using json_group_object().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  validateAggregateFunction,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  JsonGroupObjectOutputSchema,
  JsonGroupObjectSchema,
  type JsonGroupObjectInput,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  isRowidAlias,
  resolveNormalizedConditions,
  resolveAndValidateAggregateExpression,
} from "./helpers.js";
import {
  resolveColumnOrExpression,
  resolveUnshadowedImplicitRowidCols,
} from "./aggregation-helpers.js";
import {
  buildStandardGroupObjectSql,
  isGroupObjectRowidNotFoundError,
  parseGroupObjectParams,
  parseGroupObjectRows,
} from "./group-object-helpers.js";

async function executeAggregateGroupObject(
  adapter: SqliteAdapter,
  input: JsonGroupObjectInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  normalizedConditions: JsonGroupObjectInput["conditions"],
  groupByCol: string | undefined,
  groupAlias: string | undefined,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const safeTable = resolvedTarget.safeTable;
  validateAggregateFunction(input.aggregateFunction ?? "");
  const safeAggExpr = await resolveAndValidateAggregateExpression(
    adapter,
    input.table,
    resolvedTarget.table,
    input.aggregateFunction ?? "",
    safeTable,
    resolvedTarget.schema,
    isCodeMode,
  );
  const keyCol = input.keyColumn
    ? await resolveColumnOrExpression(
        adapter,
        input.table,
        resolvedTarget.table,
        input.keyColumn,
        safeTable,
        input.allowExpressions,
        "keyColumn",
        resolvedTarget.schema,
        isCodeMode,
      )
    : "rowid";

  const queryParams: unknown[] = [];
  const whereConditions = [`${keyCol} IS NOT NULL`];
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(normalizedConditions, getWhereClause(input));
    if (whereSql !== "") {
      whereConditions.push(`(${whereSql})`);
      queryParams.push(...whereParams);
    }
  }
  const limitSuffix =
    input.offset > 0
      ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
      : ` LIMIT ${input.limit}`;

  const whereClauseSql = whereConditions.join(" AND ");
  let subquery: string;
  let outerSelect: string;
  let outerGroupBy = "";
  if (groupByCol !== undefined && groupAlias !== undefined) {
    subquery = `SELECT ${groupByCol} as group_key, ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable} WHERE ${whereClauseSql} GROUP BY ${groupByCol}, ${keyCol}${limitSuffix}`;
    outerSelect = `CASE WHEN typeof(_sub.group_key) = 'integer' AND (_sub.group_key > 9007199254740991 OR _sub.group_key < -9007199254740991) THEN CAST(_sub.group_key AS TEXT) ELSE _sub.group_key END AS ${groupAlias}, json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
    outerGroupBy = ` GROUP BY _sub.group_key`;
  } else {
    subquery = `SELECT ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable} WHERE ${whereClauseSql} GROUP BY ${keyCol}${limitSuffix}`;
    outerSelect = `json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
  }

  const sql = `SELECT ${outerSelect} FROM (${subquery}) AS _sub${outerGroupBy}`;
  let result;
  try {
    result = await adapter.executeReadQuery(sql, queryParams);
  } catch (error: unknown) {
    if (isGroupObjectRowidNotFoundError(error) && !input.keyColumn) {
      throw new ValidationError(
        "keyColumn is required for views and WITHOUT ROWID tables",
        "VALIDATION_ERROR",
      );
    }
    throw error;
  }

  const parsedRows = parseGroupObjectRows(result.rows, groupAlias);
  return {
    success: true,
    rowCount: parsedRows.length,
    rows: parsedRows,
  };
}

async function runStandardGroupObjectWithFallback(
  adapter: SqliteAdapter,
  input: JsonGroupObjectInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  subqueryAlias: string,
  rowidCols: string[],
  keyColumn: string,
  valueColumn: string,
  rawValueCol: string,
  normalizedConditions: JsonGroupObjectInput["conditions"],
  groupByCol: string | undefined,
  safeGroupObjSelectExpr: string | undefined,
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  const { sql, queryParams } = buildStandardGroupObjectSql(
    resolvedTarget.safeTable,
    subqueryAlias,
    rowidCols,
    keyColumn,
    valueColumn,
    normalizedConditions,
    input,
    groupByCol,
    safeGroupObjSelectExpr,
    true,
  );
  try {
    return await adapter.executeReadQuery(sql, queryParams);
  } catch (error: unknown) {
    if (!isGroupObjectRowidNotFoundError(error)) throw error;
    if (!input.keyColumn) {
      throw new ValidationError(
        "keyColumn is required for views and WITHOUT ROWID tables",
        "VALIDATION_ERROR",
      );
    }
    const referencesRowid =
      isRowidAlias(input.keyColumn, resolvedTarget.table, resolvedTarget.schema) ||
      isRowidAlias(rawValueCol, resolvedTarget.table, resolvedTarget.schema) ||
      (input.groupByColumn !== undefined &&
        isRowidAlias(
          input.groupByColumn,
          resolvedTarget.table,
          resolvedTarget.schema,
        ));
    if (referencesRowid) throw error;
    const { sql: fallbackSql } = buildStandardGroupObjectSql(
      resolvedTarget.safeTable,
      subqueryAlias,
      [],
      keyColumn,
      valueColumn,
      normalizedConditions,
      input,
      groupByCol,
      safeGroupObjSelectExpr,
      false,
    );
    return adapter.executeReadQuery(fallbackSql, queryParams);
  }
}

async function executeStandardGroupObject(
  adapter: SqliteAdapter,
  input: JsonGroupObjectInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  subqueryAlias: string,
  normalizedConditions: JsonGroupObjectInput["conditions"],
  groupByCol: string | undefined,
  groupAlias: string | undefined,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const safeTable = resolvedTarget.safeTable;
  const rawValueCol = input.valueColumn ?? "";
  const keyColumn = input.keyColumn
    ? await resolveColumnOrExpression(
        adapter,
        input.table,
        resolvedTarget.table,
        input.keyColumn,
        safeTable,
        input.allowExpressions,
        "keyColumn",
        resolvedTarget.schema,
        isCodeMode,
      )
    : "rowid";
  const valueColumn = await resolveColumnOrExpression(
    adapter,
    input.table,
    resolvedTarget.table,
    rawValueCol,
    safeTable,
    input.allowExpressions,
    "valueColumn",
    resolvedTarget.schema,
    isCodeMode,
  );
  const rowidCols = await resolveUnshadowedImplicitRowidCols(
    adapter,
    resolvedTarget,
    input.allowExpressions,
    [keyColumn, valueColumn, groupByCol],
  );
  const safeGroupObjSelectExpr =
    groupByCol !== undefined && groupAlias !== undefined
      ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
      : undefined;

  const result = await runStandardGroupObjectWithFallback(
    adapter,
    input,
    resolvedTarget,
    subqueryAlias,
    rowidCols,
    keyColumn,
    valueColumn,
    rawValueCol,
    normalizedConditions,
    groupByCol,
    safeGroupObjSelectExpr,
  );

  const parsedRows = parseGroupObjectRows(result.rows, groupAlias);
  return {
    success: true,
    rowCount: parsedRows.length,
    rows: parsedRows,
  };
}

async function executeJsonGroupObject(
  adapter: SqliteAdapter,
  input: JsonGroupObjectInput,
  isCodeMode: boolean,
): Promise<Record<string, unknown> | ErrorResponse> {
  if (input.aggregateFunction && input.valueColumn) {
    throw new ValidationError(
      "Cannot specify both valueColumn and aggregateFunction. Use aggregateFunction for aggregates or valueColumn for standard grouping.",
      "VALIDATION_ERROR",
    );
  }
  if (!input.aggregateFunction && !input.valueColumn) {
    throw new ValidationError(
      "valueColumn is required unless using aggregateFunction parameter",
      "VALIDATION_ERROR",
    );
  }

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
  const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);
  const normalizedConditions = await resolveNormalizedConditions(
    adapter,
    input.table,
    resolvedTarget,
    input.conditions,
    isCodeMode,
  );

  let groupByCol: string | undefined;
  let groupAlias: string | undefined;
  if (input.groupByColumn) {
    groupByCol = await resolveColumnOrExpression(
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
    groupAlias =
      input.allowExpressions ||
      groupByCol === '"object_result"' ||
      groupByCol === '"array_result"'
        ? '"group_val"'
        : groupByCol;
  }

  if (input.aggregateFunction) {
    return executeAggregateGroupObject(
      adapter,
      input,
      resolvedTarget,
      normalizedConditions,
      groupByCol,
      groupAlias,
      isCodeMode,
    );
  }
  return executeStandardGroupObject(
    adapter,
    input,
    resolvedTarget,
    subqueryAlias,
    normalizedConditions,
    groupByCol,
    groupAlias,
    isCodeMode,
  );
}

async function handleJsonGroupObject(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonGroupObjectInput;
  try {
    input = await parseGroupObjectParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
  try {
    return await executeJsonGroupObject(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Aggregate key-value pairs into JSON object
 */
export function createJsonGroupObjectTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_object",
    description:
      "Aggregate key-value pairs into a JSON object using json_group_object().",
    group: "json",
    inputSchema: JsonGroupObjectSchema,
    outputSchema: JsonGroupObjectOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Object"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonGroupObject(adapter, params, context),
  };
}
