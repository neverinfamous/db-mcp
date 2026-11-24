import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { assertWindowDynamicNumericColumn } from "../basic-count-target.js";
import {
  ROWID_ALIASES,
  pickSafeWindowAlias,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
  getWindowColumnList,
} from "./helpers.js";
import { resolveSharedRunningTotalInput } from "./cumulative-resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type { RequestContext, ToolDefinition } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { WindowRunningTotalSchema } from "../../../schemas/stats/advanced.js";
import { WindowRunningTotalOutputSchema } from "../../../schemas/native.js";

function buildRunningTotalSql(
  columnList: string,
  table: string,
  whereSql: string,
  outerOrderBy: string,
  limit: number | undefined,
  offset: number | undefined,
  projectedColumns: string[] | undefined,
  uniqueProjectedCols: string[],
  qInternalAlias: string,
  sumExpr: string,
): string {
  let q = `SELECT ${columnList}, ${sumExpr} as ${qInternalAlias} FROM ${table}`;
  if (whereSql !== "") q += ` WHERE ${whereSql}`;
  q += ` ${outerOrderBy}`;
  if (limit !== undefined && limit > 0) q += ` LIMIT ${limit}`;
  if (offset !== undefined && offset > 0) q += ` OFFSET ${offset}`;
  if ((projectedColumns ?? []).length > 0) {
    const outerCols = uniqueProjectedCols
      .map((c) => {
        const qc = quoteSingleIdentifier(c);
        return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
      })
      .concat([
        `CASE WHEN typeof(${qInternalAlias}) = 'integer' AND (${qInternalAlias} > 9007199254740991 OR ${qInternalAlias} < -9007199254740991) THEN CAST(${qInternalAlias} AS TEXT) ELSE ${qInternalAlias} END AS "running_total"`,
      ])
      .join(", ");
    return `SELECT ${outerCols} FROM (${q})`;
  }
  return q.replace(`as ${qInternalAlias}`, "as running_total");
}

async function executeRunningTotalQueryWithOverflowFallback(
  adapter: SqliteAdapter,
  col: string,
  columnList: string,
  table: string,
  overClause: string,
  whereSql: string,
  outerOrderBy: string,
  limit: number | undefined,
  offset: number | undefined,
  projectedColumns: string[] | undefined,
  queryParams: unknown[],
): Promise<{
  result: { rows?: Record<string, unknown>[] };
  finiteExpr: string;
}> {
  const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
  const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
  const scale = "9.332636185032189e-302";
  const scaledRunningSum = `(SUM(${finiteExpr} * ${scale}) ${overClause} / ${scale})`;
  const runningTotalExpr = `CASE WHEN ABS(CAST(SUM(${finiteExpr}) ${overClause} AS REAL)) >= 9e999 AND ABS(${scaledRunningSum}) < 9e999 THEN ${scaledRunningSum} ELSE SUM(${finiteExpr}) ${overClause} END`;

  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter(
        (c) => c.toLowerCase() !== "running_total",
      ),
    ),
  ];
  const internalAlias = pickSafeWindowAlias(
    "_mcp_running_total_",
    projectedColumns,
  );
  const qInternalAlias = quoteSingleIdentifier(internalAlias);

  const buildSql = (sumExpr: string): string =>
    buildRunningTotalSql(
      columnList,
      table,
      whereSql,
      outerOrderBy,
      limit,
      offset,
      projectedColumns,
      uniqueProjectedCols,
      qInternalAlias,
      sumExpr,
    );

  let result: { rows?: Record<string, unknown>[] };
  try {
    result = await adapter.executeReadQuery(
      buildSql(runningTotalExpr),
      queryParams,
    );
  } catch (queryErr: unknown) {
    const msg =
      queryErr instanceof Error ? queryErr.message : String(queryErr);
    if (!/integer overflow/i.test(msg)) throw queryErr;
    const realCastExpr = `CAST(${finiteExpr} AS REAL)`;
    const fallbackExpr = `CASE WHEN ABS(SUM(${realCastExpr}) ${overClause}) >= 9e999 AND ABS(${scaledRunningSum}) < 9e999 THEN ${scaledRunningSum} ELSE SUM(${realCastExpr}) ${overClause} END`;
    result = await adapter.executeReadQuery(
      buildSql(fallbackExpr),
      queryParams,
    );
  }
  return { result, finiteExpr };
}

async function resolveRunningTotalClauses(
  adapter: SqliteAdapter,
  input: Awaited<ReturnType<typeof resolveSharedRunningTotalInput>>["input"],
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
  isCodeMode: boolean,
): Promise<{
  overClause: string;
  outerOrderBy: string;
  columnList: string;
  hint: string | undefined;
  projectedColumns: string[] | undefined;
  whereSql: string;
  whereParams: unknown[];
}> {
  const partitionExpr = input.partitionBy
    ? await sanitizePartitionBy(
        input.partitionBy,
        tableCheck.table,
        adapter,
        input.table,
        isCodeMode,
      )
    : "";
  const partitionSql = partitionExpr ? `PARTITION BY ${partitionExpr}` : "";
  const orderByExpr = await sanitizeOrderByExpr(
    input.orderBy,
    tableCheck.table,
    adapter,
    input.table,
    isCodeMode,
  );
  const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;

  const { columnList, hint, projectedColumns } = await getWindowColumnList(
    adapter,
    input.table,
    input.selectColumns,
    tableCheck.table,
    resolvedCol,
    tableCheck.schema,
    isCodeMode,
  );

  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    input.table,
    tableCheck.table,
    input,
    isCodeMode,
  );
  const outerOrderBy = partitionExpr
    ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;

  return {
    overClause,
    outerOrderBy,
    columnList,
    hint,
    projectedColumns,
    whereSql,
    whereParams,
  };
}

async function executeWindowRunningTotal(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { input, tableCheck, resolvedCol } =
    await resolveSharedRunningTotalInput(adapter, params, isCodeMode);
  const queryParams: unknown[] = [];

  const table = formatStatTable(input.table, tableCheck);
  const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
    ? resolvedCol.toLowerCase()
    : quoteSingleIdentifier(resolvedCol);

  const {
    overClause,
    outerOrderBy,
    columnList,
    hint,
    projectedColumns,
    whereSql,
    whereParams,
  } = await resolveRunningTotalClauses(
    adapter,
    input,
    tableCheck,
    resolvedCol,
    isCodeMode,
  );
  if (whereSql !== "") queryParams.push(...whereParams);

  const { result, finiteExpr } =
    await executeRunningTotalQueryWithOverflowFallback(
      adapter,
      col,
      columnList,
      table,
      overClause,
      whereSql,
      outerOrderBy,
      input.limit,
      input.offset,
      projectedColumns,
      queryParams,
    );

  await assertWindowDynamicNumericColumn(
    adapter,
    input.table,
    tableCheck,
    resolvedCol,
    input.column,
    table,
    col,
    finiteExpr,
    whereSql,
    whereParams,
    result.rows,
    "running_total",
  );

  return {
    success: true,
    valueColumn: resolvedCol,
    rowCount: result.rows?.length ?? 0,
    rows:
      result.rows?.map((row) => {
        const formatted: Record<string, unknown> = {};
        for (const k in row) {
          formatted[k] = formatCellValue(row[k]);
        }
        return formatted;
      }) ?? [],
    ...(hint ? { hint } : {}),
  };
}

async function handleWindowRunningTotal(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeWindowRunningTotal(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createWindowRunningTotalTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowRunningTotal",
    description: "Calculate running total over a partition.",
    group: "stats",
    inputSchema: WindowRunningTotalSchema,
    outputSchema: WindowRunningTotalOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Running Total"),
    handler: (params: unknown, context: RequestContext) =>
      handleWindowRunningTotal(adapter, params, context),
  };
}
