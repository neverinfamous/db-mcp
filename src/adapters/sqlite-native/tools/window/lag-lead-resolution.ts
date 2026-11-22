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
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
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
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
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

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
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
  let tableCheck: { schema?: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        input.table,
        input.column,
        isCodeMode,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.column = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverNativeLagLeadExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
          unsplitMissingField,
          schemaErr,
        );
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateWindowTableExists(
        adapter,
        input.table,
        isCodeMode,
      );
    } catch (err: unknown) {
      if (!isCodeMode) {
        throw err;
      }
      tableCheck = await recoverNativeLagLeadTableLookup(
        adapter,
        input,
        unsplitTableCandidate,
        unsplitMissingField,
        rawSelectColumnsWasSingleString,
        err,
      );
    }
  }

  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
      isCodeMode,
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
    resolvedCol = recovered.resolvedCol;
  }

  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
    isCodeMode,
  );
  const sanitizedPartition =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await validatePartitionByColumns(
          adapter,
          input.table,
          input.partitionBy,
          isCodeMode,
        )
      : "";

  return {
    input,
    normalizedDirection,
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
