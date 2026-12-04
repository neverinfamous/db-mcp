/**
 * Input & Target Resolution for Native SQLite cumulative window tools
 * (`sqlite_window_running_total` and `sqlite_window_moving_avg`).
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import type {
  WindowMovingAvgInput,
  WindowRunningTotalInput,
} from "../../../sqlite/schemas/stats/advanced.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { prepareDirectStatsCumulativeCandidate } from "../../../sqlite/tools/stats/window/cumulative-resolution.js";
import {
  prepareCodeModeStatsCumulativeCandidate,
  type PreparedCumulativeCodeMode,
} from "../../../sqlite/tools/stats/window/cumulative-recovery.js";
import {
  recoverNativeCumulativeColumnErr,
  recoverNativeCumulativeExplicitSchemaErr,
  recoverNativeCumulativeTableLookup,
  type CumulativeWindowTargetInput,
} from "./cumulative-recovery.js";
import {
  loadWindowTableMetadataForCheck,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateNumericColumn,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./helpers.js";

export type { CumulativeWindowTargetInput } from "./cumulative-recovery.js";

export interface ResolvedCumulativeWindowTarget {
  tableCheck: { schema?: string; table: string };
  tableMeta?: WindowTableMetadata;
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

/**
 * Validate and resolve parameters and table/column targets for
 * `sqlite_window_running_total`.
 */
export async function resolveNativeRunningTotalTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedCumulativeWindowTarget & { input: WindowRunningTotalInput }> {
  if (!isCodeMode) {
    const input = await prepareDirectStatsCumulativeCandidate(
      asSqliteAdapter(adapter),
      params,
      "windowRunningTotal",
    );
    const resolved = await resolveCumulativeWindowTarget(
      adapter,
      input,
      {
        unsplitTableCandidate: undefined,
        unsplitMissingField: "column",
        rawSelectColumnsWasSingleString: false,
      },
      false,
    );
    return { input, ...resolved };
  }

  const prepared = await prepareCodeModeStatsCumulativeCandidate(
    asSqliteAdapter(adapter),
    params,
    "windowRunningTotal",
  );
  const resolved = await resolveCumulativeWindowTarget(
    adapter,
    prepared.input,
    prepared,
    true,
  );
  return { input: prepared.input, ...resolved };
}

/**
 * Validate and resolve parameters and table/column targets for
 * `sqlite_window_moving_avg`.
 */
export async function resolveNativeMovingAvgTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedCumulativeWindowTarget & { input: WindowMovingAvgInput }> {
  if (!isCodeMode) {
    const input = await prepareDirectStatsCumulativeCandidate(
      asSqliteAdapter(adapter),
      params,
      "windowMovingAvg",
    );
    const resolved = await resolveCumulativeWindowTarget(
      adapter,
      input,
      {
        unsplitTableCandidate: undefined,
        unsplitMissingField: "column",
        rawSelectColumnsWasSingleString: false,
      },
      false,
    );
    return { input, ...resolved };
  }

  const prepared = await prepareCodeModeStatsCumulativeCandidate(
    asSqliteAdapter(adapter),
    params,
    "windowMovingAvg",
  );
  const resolved = await resolveCumulativeWindowTarget(
    adapter,
    prepared.input,
    prepared,
    true,
  );
  return { input: prepared.input, ...resolved };
}

async function resolveCumulativeTableCheck(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Pick<
    PreparedCumulativeCodeMode<CumulativeWindowTargetInput>,
    | "unsplitTableCandidate"
    | "unsplitMissingField"
    | "rawSelectColumnsWasSingleString"
  >,
  isCodeMode: boolean,
): Promise<{ schema?: string; table: string }> {
  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        asSqliteAdapter(adapter),
        input.schema,
        input.table,
        input.column,
        isCodeMode,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.column = explicitTarget.effectiveColumn;
      }
      return (
        explicitTarget.tableCheck ??
        (await validateWindowTableExists(adapter, input.table, isCodeMode))
      );
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        await recoverNativeCumulativeExplicitSchemaErr(
          adapter,
          input.schema,
          preprocessed.unsplitTableCandidate,
          preprocessed.unsplitMissingField,
          schemaErr,
        );
      }
      throw schemaErr;
    }
  }
  try {
    return await validateWindowTableExists(adapter, input.table, isCodeMode);
  } catch (err: unknown) {
    if (!isCodeMode) {
      throw err;
    }
    return recoverNativeCumulativeTableLookup(
      adapter,
      input,
      preprocessed,
      err,
    );
  }
}

async function resolveCumulativeTableAndColumn(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Pick<
    PreparedCumulativeCodeMode<CumulativeWindowTargetInput>,
    | "unsplitTableCandidate"
    | "unsplitMissingField"
    | "rawSelectColumnsWasSingleString"
  >,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema?: string; table: string };
  tableMeta: WindowTableMetadata;
  resolvedCol: string;
}> {
  const tableCheck = await resolveCumulativeTableCheck(
    adapter,
    input,
    preprocessed,
    isCodeMode,
  );
  const tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);
  try {
    const resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
      isCodeMode,
      tableMeta,
    );
    return { tableCheck, tableMeta, resolvedCol };
  } catch (colErr: unknown) {
    if (!isCodeMode) {
      throw colErr;
    }
    const colRecovered = await recoverNativeCumulativeColumnErr(
      adapter,
      input,
      preprocessed.rawSelectColumnsWasSingleString,
      tableCheck,
      colErr,
    );
    const nextCheck = colRecovered.tableCheck ?? tableCheck;
    const nextMeta =
      colRecovered.tableCheck !== undefined
        ? await loadWindowTableMetadataForCheck(adapter, nextCheck)
        : tableMeta;
    return {
      tableCheck: nextCheck,
      tableMeta: nextMeta,
      resolvedCol: colRecovered.resolvedCol,
    };
  }
}

/**
 * Resolve table, column, `orderBy`, and `partitionBy` targets for cumulative
 * window tools on Native SQLite.
 */
export async function resolveCumulativeWindowTarget(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Pick<
    PreparedCumulativeCodeMode<CumulativeWindowTargetInput>,
    | "unsplitTableCandidate"
    | "unsplitMissingField"
    | "rawSelectColumnsWasSingleString"
  >,
  isCodeMode = false,
): Promise<ResolvedCumulativeWindowTarget> {
  const { tableCheck, tableMeta, resolvedCol } =
    await resolveCumulativeTableAndColumn(
      adapter,
      input,
      preprocessed,
      isCodeMode,
    );

  await validateNumericColumn(
    adapter,
    input.table,
    resolvedCol,
    isCodeMode,
    tableMeta,
  );
  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
    isCodeMode,
    0,
    tableMeta,
  );
  const sanitizedPartition = input.partitionBy
    ? await validatePartitionByColumns(
        adapter,
        input.table,
        input.partitionBy,
        isCodeMode,
        0,
        tableMeta,
      )
    : "";

  return {
    tableCheck,
    tableMeta,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
