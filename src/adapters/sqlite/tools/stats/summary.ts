import {
  isNumericType,
  buildStatWhereClause,
} from "./helpers.js";
import { resolveSummaryTargetAndColumns } from "./summary-resolution.js";
/**
 * Summary Statistics Tool
 *
 * Get summary statistics (count, avg, min, max) for multiple columns at once.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  StatsSummaryOutputSchema,
  SummaryStatsSchema,
} from "../../schemas/stats.js";

/**
 * Summary statistics for all numeric columns
 */
export function createSummaryStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_summary",
    description: "Get summary statistics for multiple columns at once.",
    group: "stats",
    inputSchema: SummaryStatsSchema,
    outputSchema: StatsSummaryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Summary Stats"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        const resolvedTarget = await resolveSummaryTargetAndColumns(
          adapter,
          params,
          isCodeMode,
        );
        const {
          input,
          tableName,
          outputTableName,
          table,
          tableCheck,
          isFtsTable,
        } = resolvedTarget;
        let { resolvedCols } = resolvedTarget;

        const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
          adapter,
          tableName,
          tableCheck.table,
          input,
          isCodeMode,
        );

        if (resolvedCols.length === 0) {
          return { success: true, table: outputTableName, summaries: [] };
        }
        if (resolvedCols.length > 100) {
          resolvedCols = resolvedCols.slice(0, 100);
        }

        const summaries: {
          column: string;
          count?: number;
          avg?: number | null;
          min?: number | string | null;
          max?: number | string | null;
          error?: string;
        }[] = [];

        const validColumns = resolvedCols
          .map((col, index) => ({ ...col, index }))
          .filter((col) => isNumericType(col.type) && !(isFtsTable && col.hidden === 1));

        const numericResults = new Map<
          number,
          { count: number; avg: number | null; min: number | string | null; max: number | string | null }
        >();

        if (validColumns.length > 0) {
          const unsafeIntBound = "9007199254740991";
          const maxSafeBig = BigInt(Number.MAX_SAFE_INTEGER);
          const exactIntExpr = (expr: string): string =>
            `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${unsafeIntBound} OR ${expr} < -${unsafeIntBound}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

          const selectParts = validColumns.map((col, i) => {
            const qc = quoteSingleIdentifier(col.sqlCol);
            const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
            const finiteExpr = `CASE WHEN ${numCheck} THEN ${qc} END`;
            const scaledExpr = `CASE WHEN ${numCheck} THEN ${qc} / 4294967296.0 END`;
            return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as nonnum_${i}, CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) ELSE AVG(${scaledExpr}) * 4294967296.0 END as avg_${i}, ${exactIntExpr(`MIN(${finiteExpr})`)} as min_${i}, ${exactIntExpr(`MAX(${finiteExpr})`)} as max_${i}`;
          });

          const sql = `SELECT ${selectParts.join(", ")} FROM ${table}${whereSql !== "" ? ` WHERE ${whereSql}` : ""}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          const row = result.rows?.[0] ?? {};

          const zeroDynamicIndices: number[] = [];
          if (whereSql !== "") {
            for (const [i, col] of validColumns.entries()) {
              if (
                (col.type === "" || col.type === "any") &&
                Number(row[`cnt_${i}`] ?? 0) === 0 &&
                Number(row[`nonnum_${i}`] ?? 0) === 0
              ) {
                zeroDynamicIndices.push(i);
              }
            }
          }

          let unfilteredRow: Record<string, unknown> = {};
          if (zeroDynamicIndices.length > 0) {
            const unfilteredParts = zeroDynamicIndices.map((i) => {
              const qc = quoteSingleIdentifier(validColumns[i]?.sqlCol ?? "");
              const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
              return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as ucnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as unonnum_${i}`;
            });
            try {
              const uRes = await adapter.executeReadQuery(`SELECT ${unfilteredParts.join(", ")} FROM ${table}`);
              unfilteredRow = uRes.rows?.[0] ?? {};
            } catch {
              unfilteredRow = {};
            }
          }

          const toNumberOrNull = (val: unknown): number | null => {
            if (val === null || val === undefined) return null;
            const num = typeof val === "number" ? val : Number(val);
            return Number.isFinite(num) ? (num === 0 ? 0 : num) : null;
          };

          const toExactNumericOrNull = (val: unknown): number | string | null => {
            if (val === null || val === undefined) return null;
            const big =
              typeof val === "bigint"
                ? val
                : typeof val === "string" && /^-?\d+$/.test(val.trim())
                  ? BigInt(val.trim())
                  : null;
            if (big !== null) {
              return big > maxSafeBig || big < -maxSafeBig ? big.toString() : Number(big) === 0 ? 0 : Number(big);
            }
            return toNumberOrNull(val);
          };

          for (const [i, col] of validColumns.entries()) {
            const count = Number(row[`cnt_${i}`] ?? 0);
            const nonnumCount = Number(row[`nonnum_${i}`] ?? 0);
            const isDynamicType = col.type === "" || col.type === "any";
            if (isDynamicType && count === 0) {
              if (nonnumCount > 0) continue;
              if (whereSql !== "") {
                const uCnt = Number(unfilteredRow[`ucnt_${i}`] ?? 0);
                const uNonnum = Number(unfilteredRow[`unonnum_${i}`] ?? 0);
                if (uCnt === 0 && (uNonnum > 0 || (isFtsTable && col.type === ""))) {
                  continue;
                }
              } else if (isFtsTable && col.type === "") {
                continue;
              }
            }
            numericResults.set(col.index, {
              count,
              avg: toNumberOrNull(row[`avg_${i}`]),
              min: toExactNumericOrNull(row[`min_${i}`]),
              max: toExactNumericOrNull(row[`max_${i}`]),
            });
          }
        }

        for (const [index, col] of resolvedCols.entries()) {
          const numRes = numericResults.get(index);
          if (numRes !== undefined) {
            summaries.push({ column: col.outputName, ...numRes });
          } else if (col.isExplicit) {
            summaries.push({ column: col.outputName, error: "Not numeric" });
          }
        }

        return { success: true, table: outputTableName, summaries };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
