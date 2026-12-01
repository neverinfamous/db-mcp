/**
 * Input & Target Resolution for `sqlite_window_lag_lead`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import type { WindowLagLeadInput } from "../../../sqlite/schemas/stats/window-lag-lead.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { prepareDirectStatsLagLeadCandidate } from "../../../sqlite/tools/stats/window/lag-lead-resolution.js";
import {
  loadWindowTableMetadataForCheck,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./helpers.js";
import {
  prepareCodeModeLagLeadCandidate,
  recoverNativeLagLeadColumnErr,
  recoverNativeLagLeadExplicitSchemaErr,
  recoverNativeLagLeadTableLookup,
} from "./lag-lead-recovery.js";

export interface ResolvedNativeLagLeadTarget {
  input: WindowLagLeadInput;
  normalizedDirection: string;
  tableCheck: { schema?: string; table: string };
  tableMeta?: WindowTableMetadata;
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

async function resolveLagLeadTableCheck(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  isCodeMode: boolean,
): Promise<
  | { kind: "recovered"; resolved: ResolvedNativeLagLeadTarget }
  | { kind: "table"; tableCheck: { schema?: string; table: string } }
> {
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
      return { kind: "table", tableCheck: explicitTarget.tableCheck };
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        const resolved = await recoverNativeLagLeadExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
          unsplitMissingField,
          schemaErr,
        );
        return { kind: "recovered", resolved };
      }
      throw schemaErr;
    }
  }
  try {
    const tableCheck = await validateWindowTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    return { kind: "table", tableCheck };
  } catch (err: unknown) {
    if (!isCodeMode) {
      throw err;
    }
    const tableCheck = await recoverNativeLagLeadTableLookup(
      adapter,
      input,
      unsplitTableCandidate,
      unsplitMissingField,
      rawSelectColumnsWasSingleString,
      err,
    );
    return { kind: "table", tableCheck };
  }
}

async function resolveLagLeadTableAndColumn(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  isCodeMode: boolean,
): Promise<
  | { kind: "recovered"; resolved: ResolvedNativeLagLeadTarget }
  | {
      kind: "resolved";
      tableCheck: { schema?: string; table: string };
      tableMeta: WindowTableMetadata;
      resolvedCol: string;
    }
> {
  const tableOutcome = await resolveLagLeadTableCheck(
    adapter,
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
    isCodeMode,
  );
  if (tableOutcome.kind === "recovered") {
    return tableOutcome;
  }
  let { tableCheck } = tableOutcome;
  let tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);

  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
      isCodeMode,
      tableMeta,
    );
  } catch (colErr: unknown) {
    if (!isCodeMode) {
      throw colErr;
    }
    const recovered = await recoverNativeLagLeadColumnErr(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      colErr,
    );
    tableCheck = recovered.tableCheck;
    tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);
    resolvedCol = recovered.resolvedCol;
  }

  return { kind: "resolved", tableCheck, tableMeta, resolvedCol };
}

export async function resolveNativeLagLeadTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeLagLeadTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowLagLeadInput;
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  let rawSelectColumnsWasSingleString = false;

  if (isCodeMode) {
    const prepared = await prepareCodeModeLagLeadCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
    unsplitMissingField = prepared.unsplitMissingField;
    rawSelectColumnsWasSingleString = prepared.rawSelectColumnsWasSingleString;
  } else {
    input = await prepareDirectStatsLagLeadCandidate(sqliteAdapter, params);
  }

  const normalizedDirection = input.direction.toLowerCase();
  const targetOutcome = await resolveLagLeadTableAndColumn(
    adapter,
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
    isCodeMode,
  );
  if (targetOutcome.kind === "recovered") {
    return targetOutcome.resolved;
  }

  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
    isCodeMode,
    0,
    targetOutcome.tableMeta,
  );
  const sanitizedPartition =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await validatePartitionByColumns(
          adapter,
          input.table,
          input.partitionBy,
          isCodeMode,
          0,
          targetOutcome.tableMeta,
        )
      : "";

  return {
    input,
    normalizedDirection,
    tableCheck: targetOutcome.tableCheck,
    tableMeta: targetOutcome.tableMeta,
    resolvedCol: targetOutcome.resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
