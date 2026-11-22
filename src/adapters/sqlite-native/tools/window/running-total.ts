import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { WindowRunningTotalOutputSchema } from "../../../sqlite/schemas/index.js";
import { RunningTotalSchema } from "./schemas.js";
import {
  validateColumnInTable,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import { assertWindowDynamicNumericColumn } from "../../../sqlite/tools/stats/basic-count-target.js";
import {
  formatCellValue,
  formatStatTable,
} from "../../../sqlite/tools/stats/helpers.js";
import { resolveNativeRunningTotalTarget } from "./cumulative-target-resolver.js";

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
      const queryParams: unknown[] = [];
      try {
        const isCodeMode = context.isCodeMode === true;
        const {
          input,
          tableCheck,
          resolvedCol,
          orderByExpr,
          sanitizedPartition,
        } = await resolveNativeRunningTotalTarget(
          adapter,
          params,
          isCodeMode,
        );

        const {
          columnList: columns,
          hint,
          projectedColumns,
        } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
          resolvedCol,
          { includeProjectedColumns: true, allowSwappedSchema: isCodeMode },
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const safeCol = quoteSingleIdentifier(resolvedCol);
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const numericExpr = `(CASE WHEN typeof(${safeCol}) IN ('integer', 'real') THEN ${safeCol} WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) != '' AND trim(${safeCol}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${safeCol} AS REAL) != 0.0 THEN CAST(${safeCol} AS REAL) WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} END`;

        let whereSqlRaw = "";
        let whereFragment = "";
        if (input.conditions || ("whereClause" in input && input.whereClause)) {
          let normalizedConditions: WhereCondition[] | undefined;
          if (input.conditions && input.conditions.length > 0) {
            normalizedConditions = [];
            for (const cond of input.conditions) {
              if (cond.isExpression) {
                normalizedConditions.push(cond);
              } else {
                const resolvedCondCol = await validateColumnInTable(
                  adapter,
                  input.table,
                  cond.column,
                  isCodeMode,
                );
                if (/^(rowid|_rowid_|oid)$/i.test(resolvedCondCol)) {
                  normalizedConditions.push({
                    ...cond,
                    column: resolvedCondCol.toLowerCase(),
                    isExpression: true,
                  });
                } else {
                  normalizedConditions.push({
                    ...cond,
                    column: quoteSingleIdentifier(resolvedCondCol),
                  });
                }
              }
            }
          }
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereSqlRaw = whereSql;
            whereFragment = ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== "running_total",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_running_total_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        const buildQuery = (sumExpr: string): string => {
          let innerSql = `
                SELECT ${columns},
                    ${sumExpr} as ${qInternalAlias}
                FROM ${safeTable}${whereFragment} ${outerOrderBy} LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0) {
            innerSql += ` OFFSET ${input.offset}`;
          }
          if ((projectedColumns ?? []).length > 0) {
            const outerCols = uniqueProjectedCols
              .map((col) => {
                const qc = quoteSingleIdentifier(col);
                return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
              })
              .concat([
                `CASE WHEN typeof(${qInternalAlias}) = 'integer' AND (${qInternalAlias} > 9007199254740991 OR ${qInternalAlias} < -9007199254740991) THEN CAST(${qInternalAlias} AS TEXT) ELSE ${qInternalAlias} END AS "running_total"`,
              ])
              .join(", ");
            return `SELECT ${outerCols} FROM (${innerSql})`;
          }
          return innerSql.replace(`as ${qInternalAlias}`, "as running_total");
        };

        const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;
        let result: { rows?: Record<string, unknown>[] };
        try {
          result = await adapter.executeReadQuery(
            buildQuery(`SUM(${finiteExpr}) ${windowClause}`),
            queryParams,
          );
        } catch (err: unknown) {
          if (err instanceof Error && /integer overflow/i.test(err.message)) {
            result = await adapter.executeReadQuery(
              buildQuery(`SUM(CAST(${finiteExpr} AS REAL)) ${windowClause}`),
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
          const scale = "9.332636185032189e-302"; // 2^-1000 (lossless IEEE-754 mantissa scaling)
          result = await adapter.executeReadQuery(
            buildQuery(
              `(SUM((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`,
            ),
            queryParams,
          );
        }

        await assertWindowDynamicNumericColumn(
          asSqliteAdapter(adapter),
          input.table,
          tableCheck,
          resolvedCol,
          input.column,
          safeTable,
          safeCol,
          `(${finiteExpr})`,
          whereSqlRaw,
          queryParams,
          result.rows,
          "running_total",
        );

        const response: Record<string, unknown> = {
          success: true,
          valueColumn: resolvedCol,
          rowCount: result.rows?.length ?? 0,
          rows:
            result.rows?.map((row) => {
              const formattedRow: Record<string, unknown> = {};
              for (const key in row) {
                formattedRow[key] = formatCellValue(row[key]);
              }
              return formattedRow;
            }) ?? [],
        };
        if (hint) response["hint"] = hint;
        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
