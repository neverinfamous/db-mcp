import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import { resolveWindowLagLeadTarget } from "./lag-lead-resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { WindowLagLeadSchema } from "../../../schemas/stats/advanced.js";
import { WindowLagLeadOutputSchema } from "../../../schemas/native.js";

function buildLagLeadFinalSql(
  direction: string,
  columnList: string,
  funcCall: string,
  overClause: string,
  table: string,
  whereSql: string,
  partitionExpr: string,
  orderByExpr: string,
  limit: number | undefined,
  pageOffset: number | undefined,
  projectedColumns: string[] | undefined,
): string {
  const outAlias = `${direction}_value`;
  const internalAlias = pickSafeWindowAlias(
    `_mcp_${outAlias}_`,
    projectedColumns,
  );
  const qInternal = quoteSingleIdentifier(internalAlias);
  let sql = `SELECT ${columnList}, ${funcCall} ${overClause} as ${qInternal} FROM ${table}`;
  if (whereSql !== "") sql += ` WHERE ${whereSql}`;
  const outerOrderBy = partitionExpr
    ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  sql += ` ${outerOrderBy}`;
  if (limit !== undefined && limit > 0) sql += ` LIMIT ${limit}`;
  if (pageOffset !== undefined && pageOffset > 0) sql += ` OFFSET ${pageOffset}`;

  if ((projectedColumns ?? []).length === 0) {
    return sql.replace(`as ${qInternal}`, `as ${outAlias}`);
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter(
        (c) => c.toLowerCase() !== outAlias.toLowerCase(),
      ),
    ),
  ];
  const qOut = quoteSingleIdentifier(outAlias);
  const outerCols = uniqueProjectedCols
    .map((c) => {
      const qc = quoteSingleIdentifier(c);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([
      `CASE WHEN typeof(${qInternal}) = 'integer' AND (${qInternal} > 9007199254740991 OR ${qInternal} < -9007199254740991) THEN CAST(${qInternal} AS TEXT) ELSE ${qInternal} END AS ${qOut}`,
    ])
    .join(", ");
  return `SELECT ${outerCols} FROM (${sql})`;
}

async function executeWindowLagLead(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { input, tableCheck, resolvedCol, orderByExpr, partitionExpr } =
    await resolveWindowLagLeadTarget(adapter, params, isCodeMode);

  const table = formatStatTable(input.table, tableCheck);
  const func = input.direction.toUpperCase();
  const partitionSql = partitionExpr ? `PARTITION BY ${partitionExpr}` : "";
  const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

  const { columnList, hint, projectedColumns } = await getWindowColumnList(
    adapter,
    input.table,
    input.selectColumns,
    tableCheck.table,
    resolvedCol,
    tableCheck.schema,
    isCodeMode,
  );

  const col = quoteSingleIdentifier(resolvedCol);
  let funcCall = `${func}(${col}, ${input.offset})`;
  if (input.defaultValue !== undefined) {
    funcCall = `${func}(${col}, ${input.offset}, ?)`;
    queryParams.push(input.defaultValue);
  }

  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    input.table,
    tableCheck.table,
    input,
    isCodeMode,
  );
  if (whereSql !== "") queryParams.push(...whereParams);

  const finalSql = buildLagLeadFinalSql(
    input.direction,
    columnList,
    funcCall,
    overClause,
    table,
    whereSql,
    partitionExpr,
    orderByExpr,
    input.limit,
    input.pageOffset,
    projectedColumns,
  );

  const result = await adapter.executeReadQuery(finalSql, queryParams);
  return {
    success: true,
    direction: input.direction,
    offset: input.offset,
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

async function handleWindowLagLead(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeWindowLagLead(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createWindowLagLeadTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowLagLead",
    description: "Calculate LAG or LEAD window functions over a partition.",
    group: "stats",
    inputSchema: WindowLagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Lag/Lead"),
    handler: (params: unknown, context: RequestContext) =>
      handleWindowLagLead(adapter, params, context),
  };
}
