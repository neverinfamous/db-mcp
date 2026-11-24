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
import { resolveSharedMovingAvgInput } from "./cumulative-resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type { RequestContext, ToolDefinition } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { WindowMovingAvgSchema } from "../../../schemas/stats/advanced.js";
import { WindowMovingAvgOutputSchema } from "../../../schemas/native.js";

function buildMovingAvgFrameClause(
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

function buildMovingAvgSql(
  col: string,
  columnList: string,
  overClause: string,
  table: string,
  whereSql: string,
  partitionExpr: string,
  orderByExpr: string,
  limit: number | undefined,
  offset: number | undefined,
  projectedColumns: string[] | undefined,
): { finalSql: string; finiteExpr: string } {
  const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
  const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
  const scale = "9.332636185032189e-302";
  const scaledExpr = `(${finiteExpr} * ${scale})`;
  const movingAvgExpr = `(CASE WHEN COUNT(${finiteExpr}) ${overClause} > 0 THEN COALESCE(CASE WHEN ABS(AVG(${finiteExpr}) ${overClause}) < 9e999 THEN AVG(${finiteExpr}) ${overClause} ELSE NULL END, (AVG(${scaledExpr}) ${overClause}) / ${scale}) ELSE NULL END)`;

  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter((c) => c.toLowerCase() !== "moving_avg"),
    ),
  ];
  const internalAlias = pickSafeWindowAlias(
    "_mcp_moving_avg_",
    projectedColumns,
  );
  const qInternalAlias = quoteSingleIdentifier(internalAlias);

  let sql = `SELECT ${columnList}, ${movingAvgExpr} as ${qInternalAlias} FROM ${table}`;
  if (whereSql !== "") sql += ` WHERE ${whereSql}`;
  const outerOrderBy = partitionExpr
    ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  sql += ` ${outerOrderBy}`;
  if (limit !== undefined && limit > 0) sql += ` LIMIT ${limit}`;
  if (offset !== undefined && offset > 0) sql += ` OFFSET ${offset}`;

  const finalSql =
    (projectedColumns ?? []).length > 0
      ? `SELECT ${uniqueProjectedCols
          .map((c) => {
            const qc = quoteSingleIdentifier(c);
            return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
          })
          .concat([`${qInternalAlias} AS "moving_avg"`])
          .join(", ")} FROM (${sql})`
      : sql.replace(`as ${qInternalAlias}`, "as moving_avg");

  return { finalSql, finiteExpr };
}

async function resolveMovingAvgClauses(
  adapter: SqliteAdapter,
  input: {
    table: string;
    orderBy: string;
    partitionBy?: string | undefined;
    windowSize: number;
    preceding?: number | undefined;
    following?: number | undefined;
  },
  tableCheck: { schema: string; table: string },
  isCodeMode: boolean,
): Promise<{
  partitionExpr: string;
  orderByExpr: string;
  overClause: string;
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
  const frameClause = buildMovingAvgFrameClause(
    input.windowSize,
    input.preceding,
    input.following,
  );
  const orderByExpr = await sanitizeOrderByExpr(
    input.orderBy,
    tableCheck.table,
    adapter,
    input.table,
    isCodeMode,
  );
  const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ${frameClause})`;
  return { partitionExpr, orderByExpr, overClause };
}

async function executeWindowMovingAvg(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { input, tableCheck, resolvedCol } = await resolveSharedMovingAvgInput(
    adapter,
    params,
    isCodeMode,
  );
  const queryParams: unknown[] = [];

  const table = formatStatTable(input.table, tableCheck);
  const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
    ? resolvedCol.toLowerCase()
    : quoteSingleIdentifier(resolvedCol);
  const { partitionExpr, orderByExpr, overClause } =
    await resolveMovingAvgClauses(adapter, input, tableCheck, isCodeMode);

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
  if (whereSql !== "") queryParams.push(...whereParams);

  const { finalSql, finiteExpr } = buildMovingAvgSql(
    col,
    columnList,
    overClause,
    table,
    whereSql,
    partitionExpr,
    orderByExpr,
    input.limit,
    input.offset,
    projectedColumns,
  );

  const result = await adapter.executeReadQuery(finalSql, queryParams);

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
    "moving_avg",
  );

  return {
    success: true,
    valueColumn: resolvedCol,
    windowSize: input.windowSize,
    ...(input.preceding !== undefined ? { preceding: input.preceding } : {}),
    ...(input.following !== undefined ? { following: input.following } : {}),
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

async function handleWindowMovingAvg(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeWindowMovingAvg(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createWindowMovingAvgTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowMovingAvg",
    description: "Calculate moving average over a partition.",
    group: "stats",
    inputSchema: WindowMovingAvgSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Moving Average"),
    handler: (params: unknown, context: RequestContext) =>
      handleWindowMovingAvg(adapter, params, context),
  };
}
