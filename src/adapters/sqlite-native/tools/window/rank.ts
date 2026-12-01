import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowRankOutputSchema } from "../../../sqlite/schemas/index.js";
import { RankSchema } from "./schemas.js";
import { resolveNativeRankTarget } from "./rank-resolution.js";
import {
  buildNormalizedWindowWhere,
  finalizeWindowSql,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";

async function executeRankWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { input, tableCheck, tableMeta, orderByExpr, sanitizedPartition } =
    await resolveNativeRankTarget(adapter, params, isCodeMode);

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(
      adapter,
      input.table,
      input.selectColumns,
      undefined,
      {
        includeProjectedColumns: true,
        allowSwappedSchema: isCodeMode,
        ...(tableMeta !== undefined ? { resolvedMeta: tableMeta } : {}),
      },
    );
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const rankFunc = input.rankType.toUpperCase();
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const internalAlias = pickSafeWindowAlias(
    `_mcp_${input.rankType}_`,
    projectedColumns,
  );
  const qInternalAlias = quoteSingleIdentifier(internalAlias);

  let sql = `
                SELECT ${columns},
                    ${rankFunc}() OVER (${partition} ORDER BY ${orderByExpr}) as ${qInternalAlias}
                FROM ${safeTable}
            `;

  const { whereSql, whereParams } = await buildNormalizedWindowWhere(
    adapter,
    input.table,
    input,
    isCodeMode,
    tableMeta,
  );
  if (whereSql !== "") {
    sql += ` WHERE ${whereSql}`;
    queryParams.push(...whereParams);
  }
  const outerOrderBy = sanitizedPartition
    ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  sql += ` ${outerOrderBy} LIMIT ${input.limit}`;
  if (input.offset !== undefined && input.offset > 0) {
    sql += ` OFFSET ${input.offset}`;
  }

  const finalSql = finalizeWindowSql(
    sql,
    projectedColumns,
    internalAlias,
    input.rankType,
  );
  const result = await adapter.executeReadQuery(finalSql, queryParams);

  const response: Record<string, unknown> = {
    success: true,
    rankType: input.rankType,
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (hint) response["hint"] = hint;
  return response;
}

/**
 * RANK/DENSE_RANK/PERCENT_RANK window functions
 */
export function createRankTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_window_rank",
    description:
      "Calculate rank of rows. RANK leaves gaps after ties, DENSE_RANK does not, PERCENT_RANK gives 0-1 range, CUME_DIST gives cumulative distribution.",
    group: "stats",
    inputSchema: RankSchema,
    outputSchema: WindowRankOutputSchema,
    annotations: readOnly("Window Rank"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeRankWindow(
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
