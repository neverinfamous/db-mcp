import {
  validateNumericColumn,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import { resolveHypothesisInputAndTarget } from "./hypothesis-resolution.js";
import { runOneSampleTTest } from "./hypothesis-ttest-one.js";
import { runTwoSampleTTest } from "./hypothesis-ttest-two.js";
import { runGroupedOrCrossAliasedTwoSampleTTest } from "./hypothesis-ttest-grouped.js";
import { runChiSquareTest } from "./hypothesis-chi-square.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  DbMcpError,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import {
  HypothesisSchema,
  StatsHypothesisOutputSchema,
} from "../../../schemas/stats.js";

/**
 * Hypothesis testing (t-test, chi-square)
 */
export function createHypothesisTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_hypothesis",
    description:
      "Perform statistical hypothesis tests: one-sample t-test, two-sample t-test, or chi-square test.",
    group: "stats",
    inputSchema: HypothesisSchema,
    outputSchema: StatsHypothesisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Hypothesis Testing"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const {
          input,
          rawExpectedMeanInput,
          effectiveTable,
          tableCheck,
          effectiveColumn,
          effectiveColumn2,
          effectiveGroupColumn,
          resolvedColumn,
          resolvedColumn2,
          resolvedGroupColumn,
        } = await resolveHypothesisInputAndTarget(
          adapter,
          params,
          isCodeMode,
        );

        const safeTable = formatStatTable(effectiveTable, tableCheck);
        const safeColumn = quoteSingleIdentifier(resolvedColumn);
        const safeColumn2 =
          resolvedColumn2 !== undefined
            ? quoteSingleIdentifier(resolvedColumn2)
            : "";
        const safeGroupColumn =
          resolvedGroupColumn !== undefined
            ? quoteSingleIdentifier(resolvedGroupColumn)
            : "";

        // Only validate numeric column for t-tests — chi-square operates on categorical data
        if (input.testType !== "chi_square") {
          await validateNumericColumn(
            adapter,
            effectiveTable,
            resolvedColumn,
            isCodeMode,
          );
          if (input.testType === "ttest_two" && resolvedColumn2 !== undefined) {
            await validateNumericColumn(
              adapter,
              effectiveTable,
              resolvedColumn2,
              isCodeMode,
            );
          }
        }

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          effectiveTable,
          tableCheck.table,
          input,
          isCodeMode,
        );

        const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";

        if (input.testType === "ttest_one") {
          try {
            return await runOneSampleTTest(
              adapter,
              safeTable,
              safeColumn,
              effectiveColumn,
              input.expectedMean ?? 0,
              rawExpectedMeanInput,
              conditions,
              whereParams,
            );
          } catch (err: unknown) {
            if (
              err instanceof DbMcpError &&
              err.code === "STATS_INSUFFICIENT_SAMPLE"
            ) {
              await assertGroupByDynamicNumericColumn(
                adapter,
                effectiveTable,
                tableCheck,
                resolvedColumn,
                effectiveColumn,
                safeTable,
                safeColumn,
                whereSql,
                whereParams,
              );
            }
            throw err;
          }
        }

        if (input.testType === "ttest_two") {
          if (resolvedColumn2 !== undefined) {
            try {
              return await runTwoSampleTTest(
                adapter,
                safeTable,
                safeColumn,
                safeColumn2,
                effectiveColumn2,
                conditions,
                whereParams,
              );
            } catch (err: unknown) {
              if (
                err instanceof DbMcpError &&
                err.code === "STATS_INSUFFICIENT_SAMPLE"
              ) {
                await assertGroupByDynamicNumericColumn(
                  adapter,
                  effectiveTable,
                  tableCheck,
                  resolvedColumn,
                  effectiveColumn,
                  safeTable,
                  safeColumn,
                  whereSql,
                  whereParams,
                );
                await assertGroupByDynamicNumericColumn(
                  adapter,
                  effectiveTable,
                  tableCheck,
                  resolvedColumn2,
                  effectiveColumn2 ?? resolvedColumn2,
                  safeTable,
                  safeColumn2,
                  whereSql,
                  whereParams,
                );
              }
              throw err;
            }
          }

          if (
            resolvedGroupColumn !== undefined &&
            effectiveGroupColumn !== undefined
          ) {
            return await runGroupedOrCrossAliasedTwoSampleTTest({
              adapter,
              effectiveTable,
              tableCheck,
              safeTable,
              safeColumn,
              resolvedColumn,
              requestedColumn: effectiveColumn,
              safeGroupColumn,
              resolvedGroup: resolvedGroupColumn,
              requestedGroup: effectiveGroupColumn,
              whereSql,
              conditions,
              whereParams,
              isCodeMode,
            });
          }

          return await runTwoSampleTTest(
            adapter,
            safeTable,
            safeColumn,
            "",
            undefined,
            conditions,
            whereParams,
          );
        }

        return await runChiSquareTest(
          adapter,
          safeTable,
          safeColumn,
          safeGroupColumn,
          effectiveColumn,
          effectiveGroupColumn,
          conditions,
          whereParams,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
