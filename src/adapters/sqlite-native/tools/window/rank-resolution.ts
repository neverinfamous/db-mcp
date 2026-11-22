/**
 * Input & Target Resolution for `sqlite_window_rank`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import type { WindowRankInput } from "../../../sqlite/schemas/stats/window-rank.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { prepareDirectStatsRankCandidate } from "../../../sqlite/tools/stats/window/resolution.js";
import {
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";
import {
  prepareCodeModeRankCandidate,
  recoverNativeRankExplicitSchemaErr,
  recoverNativeRankOrderByErr,
  recoverNativeRankPartitionErr,
  recoverNativeRankTableLookup,
} from "./rank-recovery.js";

export interface ResolvedNativeRankTarget {
  input: WindowRankInput;
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
  sanitizedPartition: string;
}

export async function resolveNativeRankTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeRankTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowRankInput;
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCodeModeRankCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectStatsRankCandidate(sqliteAdapter, params);
  }

  let tableCheck: { schema?: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        input.table,
        input.orderBy,
        isCodeMode,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.orderBy = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverNativeRankExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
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
      tableCheck = await recoverNativeRankTableLookup(
        adapter,
        input,
        unsplitTableCandidate,
        err,
      );
    }
  }

  let orderByExpr: string;
  try {
    orderByExpr = await validateOrderByColumns(
      adapter,
      input.table,
      input.orderBy,
      isCodeMode,
    );
  } catch (orderErr: unknown) {
    if (!isCodeMode) {
      throw orderErr;
    }
    const recovered = await recoverNativeRankOrderByErr(
      adapter,
      input,
      orderErr,
    );
    if (recovered.tableCheck !== undefined) {
      tableCheck = recovered.tableCheck;
    }
    orderByExpr = recovered.orderByExpr;
  }

  let sanitizedPartition = "";
  if (input.partitionBy !== undefined && input.partitionBy !== "") {
    try {
      sanitizedPartition = await validatePartitionByColumns(
        adapter,
        input.table,
        input.partitionBy,
        isCodeMode,
      );
    } catch (partErr: unknown) {
      if (!isCodeMode) {
        throw partErr;
      }
      const recovered = await recoverNativeRankPartitionErr(
        adapter,
        input,
        partErr,
      );
      tableCheck = recovered.tableCheck;
      orderByExpr = recovered.orderByExpr;
      sanitizedPartition = "";
    }
  }

  return {
    input,
    tableCheck,
    orderByExpr,
    sanitizedPartition,
  };
}
