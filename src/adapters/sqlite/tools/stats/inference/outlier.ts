import {
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import {
  computePowerOf2Scale,
  fetchOutliersWithRowid,
  resolveOutlierInputAndTarget,
  type OutlierInput,
} from "./outlier-helpers.js";
import {
  OUTLIER_MATH_INVALID_MSG as MATH_INVALID_MSG,
  addIntBase,
  analyzeOutlierPass1,
  normZero,
} from "./outlier-math.js";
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
  OutlierSchema,
  StatsOutliersOutputSchema,
} from "../../../schemas/stats.js";

interface OutlierContext {
  adapter: SqliteAdapter;
  input: OutlierInput;
  safeTable: string;
  safeColumn: string;
  tableCheck: { schema: string; table: string };
  conditions: string;
  whereParams: unknown[];
  effectiveMax: number;
  queryLimit: number;
  total: number;
  minVal: number;
  maxAbs: number;
  isConstantColumn: boolean;
  useIntShift: boolean;
  valExpr: string;
  intMin: string | null;
  rawMean: unknown;
}

async function fetchDetectedOutliers(
  ctx: OutlierContext,
  exprLowerBound: number,
  exprUpperBound: number,
): Promise<{
  actualTotalOutliers: number;
  returnedOutliers: Awaited<ReturnType<typeof fetchOutliersWithRowid>>;
  truncated: boolean;
}> {
  const countResult = await ctx.adapter.executeReadQuery(
    `SELECT COUNT(*) as c FROM ${ctx.safeTable}
     WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}
       AND (${ctx.valExpr} < ? OR ${ctx.valExpr} > ?)`,
    [...ctx.whereParams, exprLowerBound, exprUpperBound],
  );
  const actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);
  const outliers = await fetchOutliersWithRowid(
    ctx.adapter,
    ctx.safeTable,
    ctx.safeColumn,
    ctx.valExpr,
    ctx.conditions,
    ctx.whereParams,
    exprLowerBound,
    exprUpperBound,
    ctx.queryLimit,
    ctx.tableCheck,
  );
  const returnedOutliers = outliers.slice(0, ctx.effectiveMax);
  const truncated = actualTotalOutliers > returnedOutliers.length;
  return { actualTotalOutliers, returnedOutliers, truncated };
}

async function resolveZScoreScaledMean(
  ctx: OutlierContext,
  initialScale: number,
): Promise<{ scale: number; scaledMean: number }> {
  if (ctx.useIntShift) {
    const shiftedStats = await ctx.adapter.executeReadQuery(
      `SELECT AVG(${ctx.valExpr}) as shifted_mean,
              MAX(ABS(${ctx.valExpr})) as shifted_max_abs
       FROM ${ctx.safeTable} WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}`,
      ctx.whereParams,
    );
    const sRow = shiftedStats.rows?.[0];
    const scale = computePowerOf2Scale(Number(sRow?.["shifted_max_abs"] ?? 0));
    return { scale, scaledMean: Number(sRow?.["shifted_mean"] ?? 0) / scale };
  }

  if (
    ctx.rawMean !== null &&
    ctx.rawMean !== undefined &&
    Number.isFinite(Number(ctx.rawMean))
  ) {
    return {
      scale: initialScale,
      scaledMean: Number(ctx.rawMean) / initialScale,
    };
  }

  const meanFallback = await ctx.adapter.executeReadQuery(
    `SELECT AVG(CAST(${ctx.safeColumn} AS REAL) / ?) as scaled_mean
     FROM ${ctx.safeTable} WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}`,
    [initialScale, ...ctx.whereParams],
  );
  const fbVal = meanFallback.rows?.[0]?.["scaled_mean"];
  if (fbVal === null || fbVal === undefined || !Number.isFinite(Number(fbVal))) {
    throw new DbMcpError(
      MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }
  return { scale: initialScale, scaledMean: Number(fbVal) };
}

async function runZScoreOutliers(
  ctx: OutlierContext,
): Promise<Record<string, unknown>> {
  const threshold = ctx.input.threshold ?? 3;
  if (ctx.total === 1 || ctx.isConstantColumn) {
    return {
      success: true,
      method: "zscore",
      stats: {
        mean: ctx.minVal,
        stdDev: 0,
        lowerBound: ctx.minVal,
        upperBound: ctx.minVal,
      },
      outlierCount: 0,
      totalRows: ctx.total,
      outliers: [],
    };
  }

  const { scale, scaledMean } = await resolveZScoreScaledMean(
    ctx,
    computePowerOf2Scale(ctx.maxAbs),
  );
  const pass2Result = await ctx.adapter.executeReadQuery(
    `SELECT SUM(((${ctx.valExpr} / ?) - ?) * ((${ctx.valExpr} / ?) - ?)) / (COUNT(*) - 1) as scaled_variance
     FROM ${ctx.safeTable} WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}`,
    [scale, scaledMean, scale, scaledMean, ...ctx.whereParams],
  );
  const rawScaledVar = pass2Result.rows?.[0]?.["scaled_variance"];
  if (rawScaledVar === null || rawScaledVar === undefined) {
    throw new DbMcpError(
      MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }

  const exprMean = scaledMean * scale;
  const stdDev = normZero(Math.sqrt(Math.max(0, Number(rawScaledVar))) * scale);
  const exprLowerBound = exprMean - threshold * stdDev;
  const exprUpperBound = exprMean + threshold * stdDev;
  const mean = normZero(addIntBase(exprMean, ctx.useIntShift, ctx.intMin));
  const lowerBound = normZero(
    addIntBase(exprLowerBound, ctx.useIntShift, ctx.intMin),
  );
  const upperBound = normZero(
    addIntBase(exprUpperBound, ctx.useIntShift, ctx.intMin),
  );
  if (
    !Number.isFinite(mean) ||
    !Number.isFinite(stdDev) ||
    !Number.isFinite(lowerBound) ||
    !Number.isFinite(upperBound)
  ) {
    throw new DbMcpError(
      MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }

  const { actualTotalOutliers, returnedOutliers, truncated } =
    await fetchDetectedOutliers(ctx, exprLowerBound, exprUpperBound);
  return {
    success: true,
    method: "zscore",
    stats: { mean, stdDev, lowerBound, upperBound },
    outlierCount: actualTotalOutliers,
    totalRows: ctx.total,
    outliers: returnedOutliers,
    ...(truncated
      ? { truncated: true, totalOutliers: actualTotalOutliers }
      : {}),
  };
}

async function runIqrOutliers(
  ctx: OutlierContext,
): Promise<Record<string, unknown>> {
  const multiplier = ctx.input.threshold ?? 1.5;
  const n = ctx.total;
  if (n === 1 || ctx.isConstantColumn) {
    return {
      success: true,
      method: "iqr",
      stats: {
        q1: ctx.minVal,
        q3: ctx.minVal,
        iqr: 0,
        lowerBound: ctx.minVal,
        upperBound: ctx.minVal,
      },
      outlierCount: 0,
      totalRows: n,
      outliers: [],
    };
  }

  const q1Result = await ctx.adapter.executeReadQuery(
    `SELECT ${ctx.valExpr} as value FROM ${ctx.safeTable}
     WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}
     ORDER BY ${ctx.safeColumn}
     LIMIT 1 OFFSET ?`,
    [...ctx.whereParams, Math.floor(n * 0.25)],
  );
  const q3Result = await ctx.adapter.executeReadQuery(
    `SELECT ${ctx.valExpr} as value FROM ${ctx.safeTable}
     WHERE ${ctx.safeColumn} IS NOT NULL${ctx.conditions}
     ORDER BY ${ctx.safeColumn}
     LIMIT 1 OFFSET ?`,
    [...ctx.whereParams, Math.floor(n * 0.75)],
  );

  const exprQ1 = Number(q1Result.rows?.[0]?.["value"] ?? 0);
  const exprQ3 = Number(q3Result.rows?.[0]?.["value"] ?? 0);
  const iqr = normZero(exprQ3 - exprQ1);
  const exprLowerBound = exprQ1 - multiplier * iqr;
  const exprUpperBound = exprQ3 + multiplier * iqr;
  const q1 = normZero(addIntBase(exprQ1, ctx.useIntShift, ctx.intMin));
  const q3 = normZero(addIntBase(exprQ3, ctx.useIntShift, ctx.intMin));
  const lowerBound = normZero(
    addIntBase(exprLowerBound, ctx.useIntShift, ctx.intMin),
  );
  const upperBound = normZero(
    addIntBase(exprUpperBound, ctx.useIntShift, ctx.intMin),
  );
  if (
    !Number.isFinite(q1) ||
    !Number.isFinite(q3) ||
    !Number.isFinite(iqr) ||
    !Number.isFinite(lowerBound) ||
    !Number.isFinite(upperBound)
  ) {
    throw new DbMcpError(
      MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }

  const { actualTotalOutliers, returnedOutliers, truncated } =
    await fetchDetectedOutliers(ctx, exprLowerBound, exprUpperBound);
  return {
    success: true,
    method: "iqr",
    stats: { q1, q3, iqr, lowerBound, upperBound },
    outlierCount: actualTotalOutliers,
    totalRows: n,
    outliers: returnedOutliers,
    ...(truncated
      ? { truncated: true, totalOutliers: actualTotalOutliers }
      : {}),
  };
}

async function queryOutlierPass1Row(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
  requestedColumn: string,
  safeTable: string,
  safeColumn: string,
  whereSql: string,
  conditions: string,
  whereParams: unknown[],
): Promise<{ pass1Row: Record<string, unknown> | undefined; total: number }> {
  const pass1Result = await adapter.executeReadQuery(
    `SELECT COUNT(*) as total,
            AVG(CAST(${safeColumn} AS REAL)) as mean,
            MIN(CAST(${safeColumn} AS REAL)) as min_val,
            MAX(CAST(${safeColumn} AS REAL)) as max_val,
            MAX(ABS(CAST(${safeColumn} AS REAL))) as max_abs,
            CAST(MIN(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_min,
            CAST(MAX(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_max,
            COUNT(CASE WHEN typeof(${safeColumn}) = 'real' THEN 1 END) as real_count
     FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
    whereParams,
  );
  const pass1Row = pass1Result.rows?.[0];
  const total = Number(pass1Row?.["total"] ?? 0);
  if (total === 0) {
    await assertGroupByDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      resolvedCol,
      requestedColumn,
      safeTable,
      safeColumn,
      whereSql,
      whereParams,
    );
    throw new DbMcpError(
      `Insufficient data in table '${effectiveTable}' for outlier detection (need at least 1 point, got 0)`,
      "STATS_INSUFFICIENT_SAMPLE",
      ErrorCategory.VALIDATION,
    );
  }
  return { pass1Row, total };
}

async function executeOutlierTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown>> {
  const isCodeMode = context.isCodeMode === true;
  const {
    input,
    effectiveTable,
    tableCheck,
    resolvedCol,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  } = await resolveOutlierInputAndTarget(adapter, params, isCodeMode);

  const safeTable = formatStatTable(effectiveTable, tableCheck);
  const safeColumn = quoteSingleIdentifier(resolvedCol);
  const effectiveMax =
    hasExplicitLimit && hasExplicitMaxOutliers
      ? Math.min(input.limit, input.maxOutliers)
      : hasExplicitLimit
        ? Math.min(input.limit, 500)
        : input.maxOutliers;
  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    effectiveTable,
    tableCheck.table,
    input,
    isCodeMode,
  );
  const conditions =
    (whereSql !== "" ? ` AND (${whereSql})` : "") +
    ` AND typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999`;

  const { pass1Row, total } = await queryOutlierPass1Row(
    adapter,
    effectiveTable,
    tableCheck,
    resolvedCol,
    input.column,
    safeTable,
    safeColumn,
    whereSql,
    conditions,
    whereParams,
  );

  const analyzed = analyzeOutlierPass1(pass1Row, safeColumn);
  const ctx: OutlierContext = {
    adapter,
    input,
    safeTable,
    safeColumn,
    tableCheck,
    conditions,
    whereParams,
    effectiveMax,
    queryLimit: effectiveMax,
    total,
    ...analyzed,
  };
  return input.method === "zscore"
    ? runZScoreOutliers(ctx)
    : runIqrOutliers(ctx);
}

async function handleOutlierTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeOutlierTool(adapter, params, context);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Outlier detection using IQR or Z-score
 */
export function createOutlierTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_outliers",
    description:
      "Detect outliers using IQR (Interquartile Range) or Z-score method.",
    group: "stats",
    inputSchema: OutlierSchema,
    outputSchema: StatsOutliersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Outlier Detection"),
    handler: (params: unknown, context: RequestContext) =>
      handleOutlierTool(adapter, params, context),
  };
}
