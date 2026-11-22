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
import { WindowMovingAvgOutputSchema } from "../../../sqlite/schemas/index.js";
import { MovingAverageSchema } from "./schemas.js";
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
import { resolveNativeMovingAvgTarget } from "./cumulative-target-resolver.js";

/**
 * Moving average
 */
export function createMovingAverageTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_moving_avg",
    description:
      "Calculate moving (rolling) average. Useful for smoothing time series data.",
    group: "stats",
    inputSchema: MovingAverageSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    annotations: readOnly("Window Moving Average"),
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
        } = await resolveNativeMovingAvgTarget(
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
        const preceding = input.preceding ?? input.windowSize - 1;
        const following = input.following ?? 0;
        let frameClause = "";
        if (preceding > 0 && following > 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND ${following} FOLLOWING`;
        } else if (preceding > 0 && following === 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW`;
        } else if (preceding === 0 && following > 0) {
          frameClause = `ROWS BETWEEN CURRENT ROW AND ${following} FOLLOWING`;
        } else {
          frameClause = `ROWS BETWEEN CURRENT ROW AND CURRENT ROW`;
        }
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
              (col) => col.toLowerCase() !== "moving_avg",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_moving_avg_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        const buildQuery = (avgExpr: string): string => {
          let innerSql = `
                SELECT ${columns},
                    ${avgExpr} as ${qInternalAlias}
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
              .concat([`${qInternalAlias} AS "moving_avg"`])
              .join(", ");
            return `SELECT ${outerCols} FROM (${innerSql})`;
          }
          return innerSql.replace(`as ${qInternalAlias}`, "as moving_avg");
        };

        const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ${frameClause})`;
        let result = await adapter.executeReadQuery(
          buildQuery(`AVG(${finiteExpr}) ${windowClause}`),
          queryParams,
        );

        if (
          result.rows?.some(
            (r) =>
              typeof r["moving_avg"] === "number" &&
              !Number.isFinite(r["moving_avg"]),
          )
        ) {
          const scale = "9.332636185032189e-302"; // 2^-1000 (lossless IEEE-754 mantissa scaling)
          result = await adapter.executeReadQuery(
            buildQuery(
              `(AVG((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`,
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
          "moving_avg",
        );

        const response: Record<string, unknown> = {
          success: true,
          valueColumn: resolvedCol,
          windowSize: input.windowSize,
          ...(input.preceding !== undefined ? { preceding: input.preceding } : {}),
          ...(input.following !== undefined ? { following: input.following } : {}),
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
