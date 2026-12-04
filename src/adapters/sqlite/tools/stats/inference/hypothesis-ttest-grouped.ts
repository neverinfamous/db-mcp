/**
 * Grouped Two-Sample Welch's t-Test Helper for sqlite_stats_hypothesis
 *
 * Supports `testType: "ttest_two"` when `groupColumn` partitions `column` into
 * 2 distinct non-null groups (`NULL` group values excluded), while preserving
 * legacy cross-aliased two-column `ttest_two` when `groupColumn` references a
 * continuous numeric column with > 2 distinct values.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import { formatCellValue, validateNumericColumn } from "../helpers.js";
import { runTwoSampleTTest } from "./hypothesis-ttest-two.js";

export interface GroupedTwoSampleParams {
  adapter: SqliteAdapter;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  safeTable: string;
  safeColumn: string;
  resolvedColumn: string;
  requestedColumn: string;
  safeGroupColumn: string;
  resolvedGroup: string;
  requestedGroup: string;
  whereSql: string;
  conditions: string;
  whereParams: unknown[];
  isCodeMode?: boolean;
}

async function executeExactTwoGroupTTest(
  params: GroupedTwoSampleParams,
  distinctGroups: Record<string, unknown>[],
): Promise<Record<string, unknown>> {
  const {
    adapter,
    effectiveTable,
    tableCheck,
    safeTable,
    safeColumn,
    resolvedColumn,
    requestedColumn,
    safeGroupColumn,
    resolvedGroup,
    requestedGroup,
    whereSql,
    conditions,
    whereParams,
  } = params;
  const groupedSubquery = `(SELECT
      CASE WHEN _grp_idx = 1 THEN _raw_val END AS "_g1_val",
      CASE WHEN _grp_idx = 2 THEN _raw_val END AS "_g2_val"
    FROM (
      SELECT ${safeColumn} AS _raw_val,
             DENSE_RANK() OVER (ORDER BY typeof(${safeGroupColumn}) ASC, ${safeGroupColumn} ASC) AS _grp_idx
      FROM ${safeTable}
      WHERE ${safeGroupColumn} IS NOT NULL${conditions}
    ))`;

  let baseRes: Record<string, unknown>;
  try {
    baseRes = await runTwoSampleTTest(
      adapter,
      groupedSubquery,
      '"_g1_val"',
      '"_g2_val"',
      requestedGroup,
      "",
      whereParams,
    );
  } catch (err: unknown) {
    if (err instanceof DbMcpError && err.code === "STATS_INSUFFICIENT_SAMPLE") {
      await assertGroupByDynamicNumericColumn(
        adapter,
        effectiveTable,
        tableCheck,
        resolvedColumn,
        requestedColumn,
        safeTable,
        safeColumn,
        whereSql,
        whereParams,
      );
    }
    throw err;
  }

  const label1 = formatCellValue(distinctGroups[0]?.["grp_val"]);
  const label2 = formatCellValue(distinctGroups[1]?.["grp_val"]);
  const rawDetails = isRecord(baseRes["details"]) ? baseRes["details"] : {};
  const g1 = isRecord(rawDetails["group1"]) ? rawDetails["group1"] : {};
  const g2 = isRecord(rawDetails["group2"]) ? rawDetails["group2"] : {};

  return {
    ...baseRes,
    details: {
      groupColumn: resolvedGroup,
      group1: { group: label1, ...g1 },
      group2: { group: label2, ...g2 },
    },
  };
}

async function tryCrossAliasedTwoSampleFallback(
  params: GroupedTwoSampleParams,
  isCodeMode: boolean,
): Promise<Record<string, unknown> | null> {
  const {
    adapter,
    effectiveTable,
    tableCheck,
    safeTable,
    safeColumn,
    safeGroupColumn,
    resolvedGroup,
    requestedGroup,
    whereSql,
    conditions,
    whereParams,
  } = params;
  try {
    await validateNumericColumn(
      adapter,
      effectiveTable,
      resolvedGroup,
      isCodeMode,
    );
    await assertGroupByDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      resolvedGroup,
      requestedGroup,
      safeTable,
      safeGroupColumn,
      whereSql,
      whereParams,
    );
  } catch {
    return null;
  }

  return runTwoSampleTTest(
    adapter,
    safeTable,
    safeColumn,
    safeGroupColumn,
    requestedGroup,
    conditions,
    whereParams,
  );
}

export async function runGroupedOrCrossAliasedTwoSampleTTest(
  params: GroupedTwoSampleParams,
): Promise<Record<string, unknown>> {
  const {
    adapter,
    effectiveTable,
    tableCheck,
    safeTable,
    safeColumn,
    resolvedColumn,
    requestedColumn,
    safeGroupColumn,
    requestedGroup,
    whereSql,
    conditions,
    whereParams,
    isCodeMode = false,
  } = params;

  const groupRowsRes = await adapter.executeReadQuery(
    `SELECT typeof(${safeGroupColumn}) AS grp_type,
            CASE
              WHEN typeof(${safeGroupColumn}) = 'integer' AND (${safeGroupColumn} > 9007199254740991 OR ${safeGroupColumn} < -9007199254740991) THEN CAST(${safeGroupColumn} AS TEXT)
              ELSE ${safeGroupColumn}
            END AS grp_val
     FROM ${safeTable}
     WHERE ${safeGroupColumn} IS NOT NULL${conditions}
     GROUP BY typeof(${safeGroupColumn}), ${safeGroupColumn}
     ORDER BY typeof(${safeGroupColumn}) ASC, ${safeGroupColumn} ASC
     LIMIT 3`,
    [...whereParams],
  );
  const distinctGroups = groupRowsRes.rows ?? [];

  if (distinctGroups.length === 2) {
    return executeExactTwoGroupTTest(params, distinctGroups);
  }

  await assertGroupByDynamicNumericColumn(
    adapter,
    effectiveTable,
    tableCheck,
    resolvedColumn,
    requestedColumn,
    safeTable,
    safeColumn,
    whereSql,
    whereParams,
  );

  if (distinctGroups.length > 2) {
    const crossResult = await tryCrossAliasedTwoSampleFallback(
      params,
      isCodeMode,
    );
    if (crossResult !== null) return crossResult;
  }

  throw new DbMcpError(
    `Two-sample t-test with groupColumn requires exactly 2 distinct non-null groups in "${requestedGroup}", got ${distinctGroups.length}.`,
    "STATS_INVALID_GROUPS",
    ErrorCategory.VALIDATION,
  );
}
