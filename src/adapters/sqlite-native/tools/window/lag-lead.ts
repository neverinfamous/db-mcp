import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowLagLeadOutputSchema } from "../../../sqlite/schemas/index.js";
import { LagLeadSchema } from "./schemas.js";
import { resolveNativeLagLeadTarget } from "./lag-lead-resolution.js";
import {
  buildNormalizedWindowWhere,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";

function buildLagLeadFinalSql(
  innerSql: string,
  projectedColumns: string[] | undefined,
  internalAlias: string,
  outAlias: string,
): string {
  const qInternal = quoteSingleIdentifier(internalAlias);
  if ((projectedColumns ?? []).length === 0) {
    return innerSql.replace(`as ${qInternal}`, `as ${outAlias}`);
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter(
        (col) => col.toLowerCase() !== outAlias.toLowerCase(),
      ),
    ),
  ];
  const qOut = quoteSingleIdentifier(outAlias);
  return `SELECT ${uniqueProjectedCols
    .map((col) => {
      const qc = quoteSingleIdentifier(col);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([
      `CASE WHEN typeof(${qInternal}) = 'integer' AND (${qInternal} > 9007199254740991 OR ${qInternal} < -9007199254740991) THEN CAST(${qInternal} AS TEXT) ELSE ${qInternal} END AS ${qOut}`,
    ])
    .join(", ")} FROM (${innerSql})`;
}

async function executeLagLeadWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const {
    input,
    normalizedDirection,
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  } = await resolveNativeLagLeadTarget(adapter, params, isCodeMode);

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(adapter, input.table, input.selectColumns, resolvedCol, {
      includeProjectedColumns: true,
      allowSwappedSchema: isCodeMode,
    });
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const func = normalizedDirection.toUpperCase();
  let defaultVal = "";
  if (input.defaultValue !== undefined) {
    defaultVal = `, ?`;
    queryParams.push(input.defaultValue);
  }
  const safeCol = quoteSingleIdentifier(resolvedCol);
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const outAlias = `${normalizedDirection}_value`;
  const internalAlias = pickSafeWindowAlias(`_mcp_${outAlias}_`, projectedColumns);
  const qInternal = quoteSingleIdentifier(internalAlias);

  let sql = `
                SELECT ${columns},
                    ${func}(${safeCol}, ${input.offset}${defaultVal}) OVER (${partition} ORDER BY ${orderByExpr}) as ${qInternal}
                FROM ${safeTable}
            `;

  const { whereSql, whereParams } = await buildNormalizedWindowWhere(
    adapter,
    input.table,
    input,
    isCodeMode,
  );
  if (whereSql !== "") {
    sql += ` WHERE ${whereSql}`;
    queryParams.push(...whereParams);
  }
  const outerOrderBy = sanitizedPartition
    ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  sql += ` ${outerOrderBy} LIMIT ${input.limit}`;
  if (input.pageOffset !== undefined && input.pageOffset > 0) {
    sql += ` OFFSET ${input.pageOffset}`;
  }

  const finalSql = buildLagLeadFinalSql(
    sql,
    projectedColumns,
    internalAlias,
    outAlias,
  );
  const result = await adapter.executeReadQuery(finalSql, queryParams);

  const response: Record<string, unknown> = {
    success: true,
    direction: normalizedDirection,
    offset: input.offset,
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (hint) response["hint"] = hint;
  return response;
}

/**
 * LAG/LEAD window functions
 */
export function createLagLeadTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_lag_lead",
    description:
      "Access previous (LAG) or next (LEAD) row values. Useful for comparing consecutive rows.",
    group: "stats",
    inputSchema: LagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    annotations: readOnly("Window Lag/Lead"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeLagLeadWindow(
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
