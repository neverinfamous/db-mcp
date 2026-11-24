import { formatStatTable, buildStatWhereClause } from "../helpers.js";
import { resolveRegressionInputAndColumns } from "./regression-resolution.js";
import { solvePolynomialRegression } from "./regression-math.js";
import {
  computeRegressionCenteredCoords,
  queryRegressionPass1Meta,
} from "./regression-pass-helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import {
  RegressionSchema,
  StatsRegressionOutputSchema,
} from "../../../schemas/stats.js";

async function queryRegressionPowerSumsRow(
  adapter: SqliteAdapter,
  safeTable: string,
  baseWhere: string,
  whereParams: unknown[],
  degree: number,
  uExpr: string,
  vExpr: string,
): Promise<Record<string, unknown>> {
  const sumCols = [
    `SUM(${vExpr}) as sum_v`,
    `SUM(${vExpr} * ${vExpr}) as sum_v2`,
  ];
  for (let p = 1; p <= degree * 2; p++) {
    sumCols.push(`SUM(${Array(p).fill(uExpr).join(" * ")}) as sum_u${p}`);
  }
  for (let p = 1; p <= degree; p++) {
    sumCols.push(
      `SUM(${Array(p).fill(uExpr).join(" * ")} * ${vExpr}) as sum_u${p}v`,
    );
  }

  const result = await adapter.executeReadQuery(
    `SELECT ${sumCols.join(", ")} FROM ${safeTable} ${baseWhere}`,
    whereParams,
  );
  const row = result.rows?.[0];
  if (!row) {
    throw new DbMcpError(
      "Failed to compute regression aggregates",
      "INTERNAL_ERROR",
      ErrorCategory.INTERNAL,
    );
  }
  return row;
}

async function executeRegressionTool(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { input, effectiveTable, tableCheck, xColumnName, yColumnName } =
    await resolveRegressionInputAndColumns(adapter, params, isCodeMode);

  const safeTable = formatStatTable(effectiveTable, tableCheck);
  const safeXColumn = quoteSingleIdentifier(xColumnName);
  const safeYColumn = quoteSingleIdentifier(yColumnName);
  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    effectiveTable,
    tableCheck.table,
    input,
    isCodeMode,
  );

  const andClause = whereSql !== "" ? ` AND (${whereSql})` : "";
  const degree = input.degree ?? 1;
  const baseWhere = `WHERE ${safeXColumn} IS NOT NULL AND typeof(${safeXColumn}) IN ('integer', 'real') AND ${safeXColumn} > -9e999 AND ${safeXColumn} < 9e999
      AND ${safeYColumn} IS NOT NULL AND typeof(${safeYColumn}) IN ('integer', 'real') AND ${safeYColumn} > -9e999 AND ${safeYColumn} < 9e999${andClause}`;

  const meta = await queryRegressionPass1Meta(
    adapter,
    effectiveTable,
    tableCheck,
    safeTable,
    safeXColumn,
    safeYColumn,
    xColumnName,
    yColumnName,
    input,
    whereSql,
    baseWhere,
    whereParams,
    degree,
  );

  const { x0, y0, scaleX, scaleY, uExpr, vExpr } =
    await computeRegressionCenteredCoords(
      adapter,
      safeTable,
      baseWhere,
      whereParams,
      meta,
    );

  const row = await queryRegressionPowerSumsRow(
    adapter,
    safeTable,
    baseWhere,
    whereParams,
    degree,
    uExpr,
    vExpr,
  );

  const { coefficients, rSquared, equation } = solvePolynomialRegression(
    meta.n,
    degree,
    row,
    x0,
    y0,
    scaleX,
    scaleY,
  );
  const roundedRSq = Math.round(rSquared * 10000) / 10000;

  return {
    success: true,
    type: degree === 1 ? "linear" : `polynomial_${degree}`,
    sampleSize: meta.n,
    coefficients,
    rSquared: Object.is(roundedRSq, -0) ? 0 : roundedRSq,
    equation,
  };
}

async function handleRegressionTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeRegressionTool(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Linear/polynomial regression analysis
 */
export function createRegressionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_regression",
    description:
      "Perform linear or polynomial regression analysis between two columns.",
    group: "stats",
    inputSchema: RegressionSchema,
    outputSchema: StatsRegressionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Regression Analysis"),
    handler: (params: unknown, context: RequestContext) =>
      handleRegressionTool(adapter, params, context),
  };
}
