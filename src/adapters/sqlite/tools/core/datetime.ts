import { buildWhereClause, type WhereCondition } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import type { z } from "zod";
import {
  DateAddCodeModeValidationSchema,
  DateAddSchema,
  DateAddValidationSchema,
  DateDiffCodeModeValidationSchema,
  DateDiffSchema,
  DateDiffValidationSchema,
  DateMathOutputSchema,
  type DateAddDirectPostPreprocessSchema,
  type DateDiffDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import { validateConvenienceTableExists } from "./convenience-schemas.js";
import { normalizeConvenienceConditions } from "./convenience.js";
import {
  preprocessDateMathParams,
  formatDateOperand,
} from "./datetime-preprocess.js";
import {
  prepareDateMathContext,
  normalizeJulianDiffValue,
} from "./datetime-context.js";

function appendDateWhereAndLimit(
  baseQuery: string,
  target: { safeTable: string; schema: string; table: string },
  resolvedColMap: ReadonlyMap<string, string>,
  conditions: WhereCondition[] | undefined,
  whereClause: string | undefined,
  limit: number | null | undefined,
  queryParams: unknown[],
): string {
  let query = baseQuery;
  const normalizedConditions =
    conditions !== undefined
      ? normalizeConvenienceConditions(
          conditions,
          target.table,
          resolvedColMap,
          target.schema,
        )
      : undefined;
  const { sql: whereSql, params: whereParams } = buildWhereClause(
    normalizedConditions,
    whereClause,
  );
  if (whereSql !== "") {
    query += ` WHERE ${whereSql}`;
    queryParams.push(...whereParams);
  }
  if (limit !== undefined && limit !== null) {
    query += ` LIMIT ${limit}`;
  }
  return query;
}

async function handleDateAdd(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: z.infer<typeof DateAddDirectPostPreprocessSchema>;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/scalar
    // coercions behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await preprocessDateMathParams(adapter, params)
      : params;
    input = isCodeMode
      ? DateAddCodeModeValidationSchema.parse(candidateParams)
      : DateAddValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  const { table, column, amount, unit, limit, selectColumns } = input;
  const tableError = await validateConvenienceTableExists(
    adapter,
    table,
    isCodeMode,
  );
  if (tableError) return tableError;

  const queryParams: unknown[] = [];
  try {
    const ctx = await prepareDateMathContext(
      adapter,
      table,
      [column],
      selectColumns,
      input.conditions,
      isCodeMode,
    );
    const formattedColumn = formatDateOperand(
      column,
      ctx.target.table,
      ctx.resolvedColMap,
      ctx.target.schema,
    );
    const modifier = `${amount > 0 ? "+" : ""}${amount} ${unit}`;
    const baseQuery = `SELECT ${ctx.selectCols}datetime(${formattedColumn}, 'auto', '${modifier}') as date_add_result FROM ${ctx.target.safeTable}`;
    const query = appendDateWhereAndLimit(
      baseQuery,
      ctx.target,
      ctx.resolvedColMap,
      input.conditions,
      input.whereClause,
      limit,
      queryParams,
    );

    const result = await adapter.executeReadQuery(query, queryParams);
    return {
      success: true,
      rows: result.rows,
      count: result.rows?.length ?? 0,
      executionTimeMs: result.executionTimeMs,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Add time to a date column
 */
export function createDateAddTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_add",
    description: "Add or subtract time from a date column",
    group: "core",
    inputSchema: DateAddSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Add"),
    handler: (params: unknown, context: RequestContext) =>
      handleDateAdd(adapter, params, context),
  };
}

function getDiffUnitMultiplier(
  unit: "days" | "hours" | "minutes" | "seconds",
): number {
  if (unit === "hours") return 24;
  if (unit === "minutes") return 24 * 60;
  if (unit === "seconds") return 24 * 60 * 60;
  return 1;
}

async function handleDateDiff(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: z.infer<typeof DateDiffDirectPostPreprocessSchema>;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/scalar
    // coercions behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await preprocessDateMathParams(adapter, params)
      : params;
    input = isCodeMode
      ? DateDiffCodeModeValidationSchema.parse(candidateParams)
      : DateDiffValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  const { table, column1, column2, unit, limit, selectColumns } = input;
  const tableError = await validateConvenienceTableExists(
    adapter,
    table,
    isCodeMode,
  );
  if (tableError) return tableError;

  const queryParams: unknown[] = [];
  try {
    const ctx = await prepareDateMathContext(
      adapter,
      table,
      [column1, column2],
      selectColumns,
      input.conditions,
      isCodeMode,
    );
    const quotedCol1 = formatDateOperand(
      column1,
      ctx.target.table,
      ctx.resolvedColMap,
      ctx.target.schema,
    );
    const quotedCol2 = formatDateOperand(
      column2,
      ctx.target.table,
      ctx.resolvedColMap,
      ctx.target.schema,
    );
    const multiplier = getDiffUnitMultiplier(unit);
    const diffExpr = `(julianday(${quotedCol1}, 'auto') - julianday(${quotedCol2}, 'auto')) * ${multiplier}`;
    const baseQuery = `SELECT ${ctx.selectCols}${diffExpr} as date_diff_result FROM ${ctx.target.safeTable}`;
    const query = appendDateWhereAndLimit(
      baseQuery,
      ctx.target,
      ctx.resolvedColMap,
      input.conditions,
      input.whereClause,
      limit,
      queryParams,
    );

    const result = await adapter.executeReadQuery(query, queryParams);
    const normalizedRows = result.rows?.map((row) => ({
      ...row,
      date_diff_result: normalizeJulianDiffValue(row["date_diff_result"], unit),
    }));

    return {
      success: true,
      rows: normalizedRows,
      count: normalizedRows?.length ?? 0,
      executionTimeMs: result.executionTimeMs,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Calculate the difference between two date columns
 */
export function createDateDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_diff",
    description: "Calculate the difference between two date/time columns",
    group: "core",
    inputSchema: DateDiffSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Diff"),
    handler: (params: unknown, context: RequestContext) =>
      handleDateDiff(adapter, params, context),
  };
}
