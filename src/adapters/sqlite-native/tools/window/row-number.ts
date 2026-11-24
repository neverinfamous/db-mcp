import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowRowNumberOutputSchema } from "../../../sqlite/schemas/index.js";
import { RowNumberSchema } from "./schemas.js";
import { resolveNativeRowNumberTarget } from "./row-number-resolution.js";
import {
  buildNormalizedWindowWhere,
  formatWindowResultRows,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { formatStatTable } from "../../../sqlite/tools/stats/helpers.js";

function buildRowNumberFinalSql(
  sql: string,
  projectedColumns: string[] | undefined,
  internalAlias: string,
): string {
  const qInternalAlias = quoteSingleIdentifier(internalAlias);
  if ((projectedColumns ?? []).length === 0) {
    return sql.replace(`as ${qInternalAlias}`, "as row_number");
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter(
        (col) => col.toLowerCase() !== "row_number",
      ),
    ),
  ];
  return `SELECT ${uniqueProjectedCols
    .map((col) => {
      const qc = quoteSingleIdentifier(col);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([`${qInternalAlias} AS "row_number"`])
    .join(", ")} FROM (${sql})`;
}

async function executeRowNumberWindow(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { input, effectiveTable, tableCheck, orderByExpr, sanitizedPartition } =
    await resolveNativeRowNumberTarget(adapter, params, isCodeMode);
  input.table = effectiveTable;

  const { columnList: columns, hint, projectedColumns } =
    await resolveSelectColumns(
      adapter,
      input.table,
      input.selectColumns,
      undefined,
      { includeProjectedColumns: true, allowSwappedSchema: isCodeMode },
    );
  const partition = sanitizedPartition ? `PARTITION BY ${sanitizedPartition}` : "";
  const safeTable = formatStatTable(input.table, {
    schema: tableCheck.schema ?? "",
    table: tableCheck.table,
  });
  const internalAlias = pickSafeWindowAlias("_mcp_row_number_", projectedColumns);
  const qInternalAlias = quoteSingleIdentifier(internalAlias);

  let sql = `
                SELECT ${columns},
                    ROW_NUMBER() OVER (${partition} ORDER BY ${orderByExpr}) as ${qInternalAlias}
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

  const finalSql = buildRowNumberFinalSql(sql, projectedColumns, internalAlias);
  const result = await adapter.executeReadQuery(finalSql, queryParams);

  const response: Record<string, unknown> = {
    success: true,
    rowCount: result.rows?.length ?? 0,
    rows: formatWindowResultRows(result.rows),
  };
  if (hint) response["hint"] = hint;
  return response;
}

/**
 * ROW_NUMBER window function
 */
export function createRowNumberTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_row_number",
    description:
      "Assign sequential row numbers based on ordering. Useful for pagination and ranking.",
    group: "stats",
    inputSchema: RowNumberSchema,
    outputSchema: WindowRowNumberOutputSchema,
    annotations: readOnly("Window Row Number"),
    requiredScopes: ["read"],
    handler: async (params: unknown, context: RequestContext) => {
      try {
        return await executeRowNumberWindow(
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
