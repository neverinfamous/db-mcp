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
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import {
  HypothesisSchema,
  StatsHypothesisOutputSchema,
} from "../../../schemas/stats.js";

async function runExplicitTwoColumnTTest(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  resolvedColumn: string,
  effectiveColumn: string,
  resolvedColumn2: string,
  effectiveColumn2: string | undefined,
  whereSql: string,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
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
    if (err instanceof DbMcpError && err.code === "STATS_INSUFFICIENT_SAMPLE") {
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

async function executeTwoSampleHypothesis(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  safeGroupColumn: string,
  resolvedColumn: string,
  effectiveColumn: string,
  resolvedColumn2: string | undefined,
  effectiveColumn2: string | undefined,
  resolvedGroupColumn: string | undefined,
  effectiveGroupColumn: string | undefined,
  whereSql: string,
  conditions: string,
  whereParams: unknown[],
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  if (resolvedColumn2 !== undefined) {
    return runExplicitTwoColumnTTest(
      adapter,
      effectiveTable,
      tableCheck,
      safeTable,
      safeColumn,
      safeColumn2,
      resolvedColumn,
      effectiveColumn,
      resolvedColumn2,
      effectiveColumn2,
      whereSql,
      conditions,
      whereParams,
    );
  }

  if (resolvedGroupColumn !== undefined && effectiveGroupColumn !== undefined) {
    return runGroupedOrCrossAliasedTwoSampleTTest({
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

  return runTwoSampleTTest(
    adapter,
    safeTable,
    safeColumn,
    "",
    undefined,
    conditions,
    whereParams,
  );
}

async function runOneSampleHypothesis(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  safeTable: string,
  safeColumn: string,
  resolvedColumn: string,
  effectiveColumn: string,
  expectedMean: number,
  rawExpectedMeanInput: unknown,
  whereSql: string,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
  try {
    return await runOneSampleTTest(
      adapter,
      safeTable,
      safeColumn,
      effectiveColumn,
      expectedMean,
      rawExpectedMeanInput,
      conditions,
      whereParams,
    );
  } catch (err: unknown) {
    if (err instanceof DbMcpError && err.code === "STATS_INSUFFICIENT_SAMPLE") {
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

async function validateHypothesisTestColumns(
  adapter: SqliteAdapter,
  testType: string,
  effectiveTable: string,
  resolvedColumn: string,
  resolvedColumn2: string | undefined,
  isCodeMode: boolean,
): Promise<void> {
  // Only validate numeric column for t-tests — chi-square operates on categorical data
  if (testType === "chi_square") return;
  await validateNumericColumn(adapter, effectiveTable, resolvedColumn, isCodeMode);
  if (testType === "ttest_two" && resolvedColumn2 !== undefined) {
    await validateNumericColumn(adapter, effectiveTable, resolvedColumn2, isCodeMode);
  }
}

function dispatchHypothesisTest(
  adapter: SqliteAdapter,
  resolved: Awaited<ReturnType<typeof resolveHypothesisInputAndTarget>>,
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  safeGroupColumn: string,
  whereSql: string,
  conditions: string,
  whereParams: unknown[],
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  if (resolved.input.testType === "ttest_one") {
    return runOneSampleHypothesis(
      adapter,
      resolved.effectiveTable,
      resolved.tableCheck,
      safeTable,
      safeColumn,
      resolved.resolvedColumn,
      resolved.effectiveColumn,
      resolved.input.expectedMean ?? 0,
      resolved.rawExpectedMeanInput,
      whereSql,
      conditions,
      whereParams,
    );
  }
  if (resolved.input.testType === "ttest_two") {
    return executeTwoSampleHypothesis(
      adapter,
      resolved.effectiveTable,
      resolved.tableCheck,
      safeTable,
      safeColumn,
      safeColumn2,
      safeGroupColumn,
      resolved.resolvedColumn,
      resolved.effectiveColumn,
      resolved.resolvedColumn2,
      resolved.effectiveColumn2,
      resolved.resolvedGroupColumn,
      resolved.effectiveGroupColumn,
      whereSql,
      conditions,
      whereParams,
      isCodeMode,
    );
  }
  return runChiSquareTest(
    adapter,
    safeTable,
    safeColumn,
    safeGroupColumn,
    resolved.effectiveColumn,
    resolved.effectiveGroupColumn,
    conditions,
    whereParams,
  );
}

async function executeHypothesisToolQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const resolved = await resolveHypothesisInputAndTarget(
    adapter,
    params,
    isCodeMode,
  );

  const safeTable = formatStatTable(
    resolved.effectiveTable,
    resolved.tableCheck,
  );
  const safeColumn = quoteSingleIdentifier(resolved.resolvedColumn);
  const safeColumn2 =
    resolved.resolvedColumn2 !== undefined
      ? quoteSingleIdentifier(resolved.resolvedColumn2)
      : "";
  const safeGroupColumn =
    resolved.resolvedGroupColumn !== undefined
      ? quoteSingleIdentifier(resolved.resolvedGroupColumn)
      : "";

  await validateHypothesisTestColumns(
    adapter,
    resolved.input.testType,
    resolved.effectiveTable,
    resolved.resolvedColumn,
    resolved.resolvedColumn2,
    isCodeMode,
  );

  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    resolved.effectiveTable,
    resolved.tableCheck.table,
    resolved.input,
    isCodeMode,
  );
  const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";

  return await dispatchHypothesisTest(
    adapter,
    resolved,
    safeTable,
    safeColumn,
    safeColumn2,
    safeGroupColumn,
    whereSql,
    conditions,
    whereParams,
    isCodeMode,
  );
}

async function handleHypothesisTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeHypothesisToolQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleHypothesisTool(adapter, params, context),
  };
}
