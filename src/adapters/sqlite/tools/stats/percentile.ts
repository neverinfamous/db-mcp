import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  preparePercentileCodeModeCandidate,
  recoverPercentileCodeModeTableTarget,
} from "./percentile-recovery.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { rowNumber } from "../../../../utils/row-accessors.js";
import {
  StatsPercentileOutputSchema,
  PercentileSchema,
  PercentileValidationSchema,
  PercentileCodeModeValidationSchema,
  preprocessPercentileDirectBase,
} from "../../schemas/stats.js";

/**
 * Percentiles
 */
export function createPercentileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_percentile",
    description:
      "Calculate percentiles (median, quartiles, etc.) for a column.",
    group: "stats",
    inputSchema: PercentileSchema,
    outputSchema: StatsPercentileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Percentile"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        let unsplitTableOrColumnInput: string | undefined;
        let candidateParams: unknown = params;

        // [INVARIANT] Gate Code Mode positional, container, snake_case, and
        // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
        if (isCodeMode) {
          const prepared = await preparePercentileCodeModeCandidate(
            adapter,
            params,
          );
          candidateParams = prepared.candidateParams;
          unsplitTableOrColumnInput = prepared.unsplitTableOrColumnInput;
        } else {
          const directPre = preprocessPercentileDirectBase(params);
          if (
            isRecord(directPre) &&
            directPre["table"] === undefined &&
            typeof directPre["column"] === "string" &&
            directPre["column"].includes(".")
          ) {
            const split = await resolveDottedWithOptionalSchema(
              adapter,
              directPre["column"],
              directPre["schema"],
              false,
            );
            if (split !== null) {
              candidateParams = {
                ...directPre,
                table: split.table,
                column: split.column,
              };
            }
          }
        }

        const input = isCodeMode
          ? PercentileCodeModeValidationSchema.parse(candidateParams)
          : PercentileValidationSchema.parse(candidateParams);

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let tableCheck: { schema: string; table: string };
        if (input.schema !== undefined) {
          try {
            const explicitTarget = await resolveExplicitStatsSchemaTarget(
              adapter,
              input.schema,
              effectiveTable,
              effectiveColumn,
              isCodeMode,
            );
            effectiveTable = explicitTarget.effectiveTable;
            if (explicitTarget.effectiveColumn !== undefined) {
              effectiveColumn = explicitTarget.effectiveColumn;
            }
            tableCheck = explicitTarget.tableCheck;
          } catch (schemaErr: unknown) {
            if (
              isCodeMode &&
              unsplitTableOrColumnInput !== undefined &&
              schemaErr instanceof ResourceNotFoundError &&
              schemaErr.code === "TABLE_NOT_FOUND"
            ) {
              let unsplitExists = false;
              try {
                await resolveExplicitStatsSchemaTarget(
                  adapter,
                  input.schema,
                  unsplitTableOrColumnInput,
                  "*",
                  true,
                );
                unsplitExists = true;
              } catch {
                // ignore
              }
              if (unsplitExists) {
                throw new ValidationError(
                  "column: Invalid input: expected string, received undefined",
                );
              }
            }
            throw schemaErr;
          }
        } else {
          try {
            tableCheck = await validateTableExists(
              adapter,
              effectiveTable,
              isCodeMode,
            );
          } catch (tableErr: unknown) {
            if (!isCodeMode) {
              throw tableErr;
            }
            const recovered = await recoverPercentileCodeModeTableTarget(
              adapter,
              effectiveTable,
              effectiveColumn,
              unsplitTableOrColumnInput,
              tableErr,
            );
            effectiveTable = recovered.effectiveTable;
            effectiveColumn = recovered.effectiveColumn;
            tableCheck = recovered.tableCheck;
          }
        }

        const resolvedCol = await validateColumnExists(
          adapter,
          effectiveTable,
          effectiveColumn,
          isCodeMode,
        );
        await validateNumericColumn(
          adapter,
          effectiveTable,
          effectiveColumn,
          isCodeMode,
        );

        const table = formatStatTable(effectiveTable, tableCheck);
        const column = quoteSingleIdentifier(resolvedCol);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
            isCodeMode,
          );

        let countSql = `SELECT
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as count,
          COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count
        FROM ${table}`;
        if (whereSql !== "") {
          countSql += ` WHERE ${whereSql}`;
        }

        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
        const count = rowNumber(countResult.rows?.[0], "count", 0);
        const nonnumCount = rowNumber(countResult.rows?.[0], "nonnum_count", 0);

        if (count === 0) {
          await assertDynamicNumericColumn(
            adapter,
            effectiveTable,
            tableCheck,
            resolvedCol,
            effectiveColumn,
            table,
            column,
            whereSql,
            nonnumCount,
          );
          return {
            success: true,
            column: resolvedCol,
            count: 0,
            percentiles: input.percentiles.map((p) => ({
              percentile: p === 0 ? 0 : p,
              value: null,
            })),
          };
        }

        const percentiles: { percentile: number; value: number | null }[] = [];
        if (input.percentiles.length > 0) {
          const selectParts = input.percentiles.map((p, i) => {
            const index = Math.ceil((p / 100) * count) - 1;
            const safeIndex = Math.max(0, Math.min(index, count - 1));

            let pSql = `SELECT ${column} FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999`;
            if (whereSql !== "") {
              pSql += ` AND (${whereSql})`;
            }
            pSql += ` ORDER BY ${column} LIMIT 1 OFFSET ${safeIndex}`;
            return `(${pSql}) as p${i}`;
          });

          const multiQueryParams: unknown[] = [];
          input.percentiles.forEach(() => {
            multiQueryParams.push(...queryParams);
          });

          const pResult = await adapter.executeReadQuery(
            `SELECT ${selectParts.join(", ")}`,
            multiQueryParams,
          );
          const pRow = pResult.rows?.[0];

          for (let i = 0; i < input.percentiles.length; i++) {
            const p = input.percentiles[i];
            if (p === undefined) continue;
            const rawVal = pRow ? pRow[`p${i}`] : null;
            let finalVal: number | null = null;
            if (rawVal !== null && rawVal !== undefined) {
              const numVal = Number(rawVal);
              if (Number.isFinite(numVal)) {
                finalVal = numVal === 0 ? 0 : numVal;
              }
            }
            percentiles.push({
              percentile: p === 0 ? 0 : p,
              value: finalVal,
            });
          }
        }

        return {
          success: true,
          column: resolvedCol,
          count,
          percentiles,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
