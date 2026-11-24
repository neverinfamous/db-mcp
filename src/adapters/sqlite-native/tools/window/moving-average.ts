import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowMovingAvgOutputSchema } from "../../../sqlite/schemas/index.js";
import { MovingAverageSchema } from "./schemas.js";
import {
  buildNormalizedWindowWhere,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { assertWindowDynamicNumericColumn } from "../../../sqlite/tools/stats/basic-count-target.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";
import { resolveNativeMovingAvgTarget } from "./cumulative-target-resolver.js";

function resolveMovingAvgFrameClause(
  windowSize: number,
  precedingArg: number | undefined,
  followingArg: number | undefined,
): string {
  const preceding = precedingArg ?? windowSize - 1;
  const following = followingArg ?? 0;
  if (preceding > 0 && following > 0) {
    return `ROWS BETWEEN ${preceding} PRECEDING AND ${following} FOLLOWING`;
  }
  if (preceding > 0 && following === 0) {
    return `ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW`;
  }
  if (preceding === 0 && following > 0) {
    return `ROWS BETWEEN CURRENT ROW AND ${following} FOLLOWING`;
  }
  return `ROWS BETWEEN CURRENT ROW AND CURRENT ROW`;
}

function buildMovingAvgSql(opts: {
  columns: string;
  avgExpr: string;
  qInternalAlias: string;
  safeTable: string;
  whereFragment: string;
  outerOrderBy: string;
  limit: number;
  offset: number | undefined;
  projectedColumns: string[] | undefined;
  uniqueProjectedCols: string[];
}): string {
  const {
    columns,
    avgExpr,
    qInternalAlias,
    safeTable,
    whereFragment,
    outerOrderBy,
    limit,
    offset,
    projectedColumns,
    uniqueProjectedCols,
  } = opts;
  let innerSql = `
                SELECT ${columns},
                    ${avgExpr} as ${qInternalAlias}
                FROM ${safeTable}${whereFragment} ${outerOrderBy} LIMIT ${limit}`;
  if (offset !== undefined && offset > 0) {
    innerSql += ` OFFSET ${offset}`;
  }
  if ((projectedColumns ?? []).length > 0) {
    const outerCols = uniqueProjectedCols
      .map((col) => {
        const qc = quoteSingleIdentifier(col);
        return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
      })
      .concat([`${qInternalAlias} AS "moving_avg"`])
      .join(", ");
    return `SELECT ${outerCols} FROM (${innerSql})`;
  }
  return innerSql.replace(`as ${qInternalAlias}`, "as moving_avg");
}

function buildWindowFiniteExpr(safeCol: string): string {
  const numericExpr = `(CASE WHEN typeof(${safeCol}) IN ('integer', 'real') THEN ${safeCol} WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) != '' AND trim(${safeCol}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${safeCol} AS REAL) != 0.0 THEN CAST(${safeCol} AS REAL) WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
  return `CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} END`;
}

async function queryMovingAvgWithOverflowFallback(
  adapter: NativeSqliteAdapter,
  makeQuery: (avgExpr: string) => string,
  finiteExpr: string,
  windowClause: string,
  queryParams: unknown[],
): Promise<Awaited<ReturnType<NativeSqliteAdapter["executeReadQuery"]>>> {
  const result = await adapter.executeReadQuery(
    makeQuery(`AVG(${finiteExpr}) ${windowClause}`),
    queryParams,
  );
  if (
    result.rows?.some(
      (r) => typeof r["moving_avg"] === "number" && !Number.isFinite(r["moving_avg"]),
    )
  ) {
    const scale = "9.332636185032189e-302";
    return adapter.executeReadQuery(
      makeQuery(`(AVG((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`),
      queryParams,
    );
  }
  return result;
}

function createMovingAvgQueryBuilder(
  columns: string,
  safeTable: string,
  whereSqlRaw: string,
  sanitizedPartition: string,
  orderByExpr: string,
  projectedColumns: string[] | undefined,
  limit: number,
  offset: number | undefined,
): (avgExpr: string) => string {
  const whereFragment = whereSqlRaw !== "" ? ` WHERE ${whereSqlRaw}` : "";
  const outerOrderBy = sanitizedPartition
    ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter((col) => col.toLowerCase() !== "moving_avg"),
    ),
  ];
  const qInternalAlias = quoteSingleIdentifier(
    pickSafeWindowAlias("_mcp_moving_avg_", projectedColumns),
  );
  return (avgExpr: string): string =>
    buildMovingAvgSql({
      columns,
      avgExpr,
      qInternalAlias,
      safeTable,
      whereFragment,
      outerOrderBy,
      limit,
      offset,
      projectedColumns,
      uniqueProjectedCols,
    });
}

async function prepareMovingAvgQueryContext(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: Awaited<ReturnType<typeof resolveNativeMovingAvgTarget>>["input"];
  tableCheck: Awaited<ReturnType<typeof resolveNativeMovingAvgTarget>>["tableCheck"];
  resolvedCol: string;
  columns: string;
  hint: string | undefined;
  safeCol: string;
  safeTable: string;
  finiteExpr: string;
  whereSqlRaw: string;
  queryParams: unknown[];
  windowClause: string;
  makeQuery: (avgExpr: string) => string;
}> {
  const queryParams: unknown[] = [];
  const { input, tableCheck, resolvedCol, orderByExpr, sanitizedPartition } =
    await resolveNativeMovingAvgTarget(adapter, params, isCodeMode);

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(adapter, input.table, input.selectColumns, resolvedCol, {
      includeProjectedColumns: true,
      allowSwappedSchema: isCodeMode,
    });
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const frameClause = resolveMovingAvgFrameClause(
    input.windowSize,
    input.preceding,
    input.following,
  );
  const safeCol = quoteSingleIdentifier(resolvedCol);
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const finiteExpr = buildWindowFiniteExpr(safeCol);

  const { whereSql: whereSqlRaw, whereParams } = await buildNormalizedWindowWhere(
    adapter,
    input.table,
    input,
    isCodeMode,
  );
  queryParams.push(...whereParams);
  const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ${frameClause})`;
  const makeQuery = createMovingAvgQueryBuilder(
    columns,
    safeTable,
    whereSqlRaw,
    sanitizedPartition,
    orderByExpr,
    projectedColumns,
    input.limit,
    input.offset,
  );
  return {
    input,
    tableCheck,
    resolvedCol,
    columns,
    hint,
    safeCol,
    safeTable,
    finiteExpr,
    whereSqlRaw,
    queryParams,
    windowClause,
    makeQuery,
  };
}

async function executeMovingAverageWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const ctx = await prepareMovingAvgQueryContext(adapter, params, isCodeMode);
  const result = await queryMovingAvgWithOverflowFallback(
    adapter,
    ctx.makeQuery,
    ctx.finiteExpr,
    ctx.windowClause,
    ctx.queryParams,
  );

  await assertWindowDynamicNumericColumn(
    asSqliteAdapter(adapter),
    ctx.input.table,
    ctx.tableCheck,
    ctx.resolvedCol,
    ctx.input.column,
    ctx.safeTable,
    ctx.safeCol,
    `(${ctx.finiteExpr})`,
    ctx.whereSqlRaw,
    ctx.queryParams,
    result.rows,
    "moving_avg",
  );

  const response: Record<string, unknown> = {
    success: true,
    valueColumn: ctx.resolvedCol,
    windowSize: ctx.input.windowSize,
    ...(ctx.input.preceding !== undefined
      ? { preceding: ctx.input.preceding }
      : {}),
    ...(ctx.input.following !== undefined
      ? { following: ctx.input.following }
      : {}),
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (ctx.hint) response["hint"] = ctx.hint;
  return response;
}

/**
 * Moving average
 */
export function createMovingAverageTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_moving_avg",
    description:
      "Calculate moving (rolling) average. Useful for smoothing time series data.",
    group: "stats",
    inputSchema: MovingAverageSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    annotations: readOnly("Window Moving Average"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeMovingAverageWindow(
          adapter,
          params,
          context.isCodeMode === true,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
