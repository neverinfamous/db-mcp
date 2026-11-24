import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowNtileOutputSchema } from "../../../sqlite/schemas/index.js";
import { NtileSchema } from "./schemas.js";
import { resolveNativeNtileTarget } from "./ntile-resolution.js";
import {
  buildNormalizedWindowWhere,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";

function buildNtileFinalSql(
  sql: string,
  projectedColumns: string[] | undefined,
  internalAlias: string,
): string {
  const qInternal = quoteSingleIdentifier(internalAlias);
  if ((projectedColumns ?? []).length === 0) {
    return sql.replace(`as ${qInternal}`, 'as "ntile"');
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter((col) => col.toLowerCase() !== "ntile"),
    ),
  ];
  return `SELECT ${uniqueProjectedCols
    .map((col) => {
      const qc = quoteSingleIdentifier(col);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([`${qInternal} AS "ntile"`])
    .join(", ")} FROM (${sql})`;
}

async function executeNtileWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { input, tableCheck, orderByExpr, sanitizedPartition } =
    await resolveNativeNtileTarget(adapter, params, isCodeMode);

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(adapter, input.table, input.selectColumns, "ntile", {
      includeProjectedColumns: true,
      allowSwappedSchema: isCodeMode,
    });
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const internalAlias = pickSafeWindowAlias("_mcp_ntile_", projectedColumns);

  let sql = `
                SELECT ${columns},
                    NTILE(${input.buckets}) OVER (${partition} ORDER BY ${orderByExpr}) as ${quoteSingleIdentifier(internalAlias)}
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
  if (input.offset !== undefined && input.offset > 0) {
    sql += ` OFFSET ${input.offset}`;
  }

  const finalSql = buildNtileFinalSql(sql, projectedColumns, internalAlias);
  const result = await adapter.executeReadQuery(finalSql, queryParams);

  const response: Record<string, unknown> = {
    success: true,
    buckets: input.buckets,
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (hint) response["hint"] = hint;
  return response;
}

/**
 * NTILE (divide into buckets/quantiles)
 */
export function createNtileTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_window_ntile",
    description:
      "Divide rows into N buckets. E.g., 4 buckets = quartiles, 10 = deciles, 100 = percentiles.",
    group: "stats",
    inputSchema: NtileSchema,
    outputSchema: WindowNtileOutputSchema,
    annotations: readOnly("Window Ntile"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeNtileWindow(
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
