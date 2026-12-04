import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowRunningTotalOutputSchema } from "../../../sqlite/schemas/index.js";
import { RunningTotalSchema } from "./schemas.js";
import {
  buildNormalizedWindowWhere,
  finalizeWindowSql,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { assertWindowDynamicNumericColumn } from "../../../sqlite/tools/stats/basic-count-target.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";
import { resolveNativeRunningTotalTarget } from "./cumulative-target-resolver.js";

function buildRunningTotalSql(opts: {
  columns: string;
  sumExpr: string;
  internalAlias: string;
  safeTable: string;
  whereFragment: string;
  outerOrderBy: string;
  limit: number;
  offset: number | undefined;
  projectedColumns: string[] | undefined;
}): string {
  const {
    columns,
    sumExpr,
    internalAlias,
    safeTable,
    whereFragment,
    outerOrderBy,
    limit,
    offset,
    projectedColumns,
  } = opts;
  const qInternalAlias = quoteSingleIdentifier(internalAlias);
  let innerSql = `
                SELECT ${columns},
                    ${sumExpr} as ${qInternalAlias}
                FROM ${safeTable}${whereFragment} ${outerOrderBy} LIMIT ${limit}`;
  if (offset !== undefined && offset > 0) {
    innerSql += ` OFFSET ${offset}`;
  }
  return finalizeWindowSql(
    innerSql,
    projectedColumns,
    internalAlias,
    "running_total",
  );
}

async function queryRunningTotalWithOverflowFallback(
  adapter: NativeSqliteAdapter,
  makeQuery: (sumExpr: string) => string,
  finiteExpr: string,
  windowClause: string,
  queryParams: unknown[],
): Promise<{ rows?: Record<string, unknown>[] }> {
  let result: { rows?: Record<string, unknown>[] };
  try {
    result = await adapter.executeReadQuery(
      makeQuery(`SUM(${finiteExpr}) ${windowClause}`),
      queryParams,
    );
  } catch (err: unknown) {
    if (err instanceof Error && /integer overflow/i.test(err.message)) {
      result = await adapter.executeReadQuery(
        makeQuery(`SUM(CAST(${finiteExpr} AS REAL)) ${windowClause}`),
        queryParams,
      );
    } else {
      throw err;
    }
  }
  if (
    result.rows?.some(
      (r) =>
        typeof r["running_total"] === "number" &&
        !Number.isFinite(r["running_total"]),
    )
  ) {
    const scale = "9.332636185032189e-302";
    result = await adapter.executeReadQuery(
      makeQuery(`(SUM((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`),
      queryParams,
    );
  }
  return result;
}

function buildFiniteRunningTotalExpr(safeCol: string): string {
  const numericExpr = `(CASE WHEN typeof(${safeCol}) IN ('integer', 'real') THEN ${safeCol} WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) != '' AND trim(${safeCol}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${safeCol} AS REAL) != 0.0 THEN CAST(${safeCol} AS REAL) WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
  return `CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} END`;
}

async function prepareRunningTotalQueryContext(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: Awaited<ReturnType<typeof resolveNativeRunningTotalTarget>>["input"];
  tableCheck: Awaited<ReturnType<typeof resolveNativeRunningTotalTarget>>["tableCheck"];
  resolvedCol: string;
  hint: string | undefined;
  safeCol: string;
  safeTable: string;
  finiteExpr: string;
  whereSqlRaw: string;
  queryParams: unknown[];
  windowClause: string;
  makeQuery: (sumExpr: string) => string;
}> {
  const queryParams: unknown[] = [];
  const { input, tableCheck, tableMeta, resolvedCol, orderByExpr, sanitizedPartition } =
    await resolveNativeRunningTotalTarget(adapter, params, isCodeMode);

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(adapter, input.table, input.selectColumns, resolvedCol, {
      includeProjectedColumns: true,
      allowSwappedSchema: isCodeMode,
      ...(tableMeta !== undefined ? { resolvedMeta: tableMeta } : {}),
    });
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const safeCol = quoteSingleIdentifier(resolvedCol);
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const finiteExpr = buildFiniteRunningTotalExpr(safeCol);
  const { whereSql: whereSqlRaw, whereParams } = await buildNormalizedWindowWhere(
    adapter,
    input.table,
    input,
    isCodeMode,
    tableMeta,
  );
  queryParams.push(...whereParams);
  const whereFragment = whereSqlRaw !== "" ? ` WHERE ${whereSqlRaw}` : "";
  const outerOrderBy = sanitizedPartition
    ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  const internalAlias = pickSafeWindowAlias(
    "_mcp_running_total_",
    projectedColumns,
  );
  const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;
  const makeQuery = (sumExpr: string): string =>
    buildRunningTotalSql({
      columns,
      sumExpr,
      internalAlias,
      safeTable,
      whereFragment,
      outerOrderBy,
      limit: input.limit,
      offset: input.offset,
      projectedColumns,
    });
  return {
    input,
    tableCheck,
    resolvedCol,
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

async function executeRunningTotalWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const ctx = await prepareRunningTotalQueryContext(adapter, params, isCodeMode);
  const result = await queryRunningTotalWithOverflowFallback(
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
    "running_total",
  );

  const response: Record<string, unknown> = {
    success: true,
    valueColumn: ctx.resolvedCol,
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (ctx.hint) response["hint"] = ctx.hint;
  return response;
}

/**
 * Running total (cumulative SUM)
 */
export function createRunningTotalTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_running_total",
    description:
      "Calculate running (cumulative) total. Useful for balance tracking, cumulative metrics.",
    group: "stats",
    inputSchema: RunningTotalSchema,
    outputSchema: WindowRunningTotalOutputSchema,
    annotations: readOnly("Window Running Total"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeRunningTotalWindow(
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
