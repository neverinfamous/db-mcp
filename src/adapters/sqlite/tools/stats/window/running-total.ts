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
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { WindowRunningTotalSchema } from "../../../schemas/stats/advanced.js";
import { WindowRunningTotalOutputSchema } from "../../../schemas/native.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const { input, tableCheck, resolvedCol } =
          await resolveSharedRunningTotalInput(
            adapter,
            params,
            isCodeMode,
          );
        const queryParams: unknown[] = [];

        const table = formatStatTable(input.table, tableCheck);
        const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
          ? resolvedCol.toLowerCase()
          : quoteSingleIdentifier(resolvedCol);
        const partitionExpr = input.partitionBy
          ? await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
              isCodeMode,
            )
          : "";
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const orderByExpr = await sanitizeOrderByExpr(
          input.orderBy,
          tableCheck.table,
          adapter,
          input.table,
          isCodeMode,
        );
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
            isCodeMode,
          );

        const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
        const scale = "9.332636185032189e-302";
        const scaledRunningSum = `(SUM(${finiteExpr} * ${scale}) ${overClause} / ${scale})`;
        const runningTotalExpr = `CASE WHEN ABS(CAST(SUM(${finiteExpr}) ${overClause} AS REAL)) >= 9e999 AND ABS(${scaledRunningSum}) < 9e999 THEN ${scaledRunningSum} ELSE SUM(${finiteExpr}) ${overClause} END`;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
          isCodeMode,
        );
        if (whereSql !== "") {
          queryParams.push(...whereParams);
        }

        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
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

        const buildSql = (sumExpr: string): string => {
          let q = `SELECT ${columnList}, ${sumExpr} as ${qInternalAlias} FROM ${table}`;
          if (whereSql !== "") q += ` WHERE ${whereSql}`;
          q += ` ${outerOrderBy}`;
          if (input.limit) q += ` LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0)
            q += ` OFFSET ${input.offset}`;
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
        };

        let result: { rows?: Record<string, unknown>[] };
        try {
          result = await adapter.executeReadQuery(
            buildSql(runningTotalExpr),
            queryParams,
          );
        } catch (queryErr: unknown) {
          const msg =
            queryErr instanceof Error ? queryErr.message : String(queryErr);
          if (/integer overflow/i.test(msg)) {
            const realCastExpr = `CAST(${finiteExpr} AS REAL)`;
            const fallbackExpr = `CASE WHEN ABS(SUM(${realCastExpr}) ${overClause}) >= 9e999 AND ABS(${scaledRunningSum}) < 9e999 THEN ${scaledRunningSum} ELSE SUM(${realCastExpr}) ${overClause} END`;
            result = await adapter.executeReadQuery(
              buildSql(fallbackExpr),
              queryParams,
            );
          } else {
            throw queryErr;
          }
        }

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
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
