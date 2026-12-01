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
  loadWindowTableMetadataForCheck,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
  type WindowTableMetadata,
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
  tableMeta?: WindowTableMetadata;
  orderByExpr: string;
  sanitizedPartition: string;
}

async function resolveRankTableCheck(
  adapter: NativeSqliteAdapter,
  input: WindowRankInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<
  | { kind: "recovered"; resolved: ResolvedNativeRankTarget }
  | { kind: "resolved"; tableCheck: { schema?: string; table: string } }
> {
  const sqliteAdapter = asSqliteAdapter(adapter);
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
      return { kind: "resolved", tableCheck: explicitTarget.tableCheck };
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        const resolved = await recoverNativeRankExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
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
    return { kind: "resolved", tableCheck };
  } catch (err: unknown) {
    if (!isCodeMode) {
      throw err;
    }
    const tableCheck = await recoverNativeRankTableLookup(
      adapter,
      input,
      unsplitTableCandidate,
      err,
    );
    return { kind: "resolved", tableCheck };
  }
}

async function resolveRankPartitionClause(
  adapter: NativeSqliteAdapter,
  input: WindowRankInput,
  tableCheck: { schema?: string; table: string },
  tableMeta: WindowTableMetadata,
  orderByExpr: string,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema?: string; table: string };
  tableMeta: WindowTableMetadata;
  orderByExpr: string;
  sanitizedPartition: string;
}> {
  if (input.partitionBy === undefined || input.partitionBy === "") {
    return { tableCheck, tableMeta, orderByExpr, sanitizedPartition: "" };
  }
  try {
    const sanitizedPartition = await validatePartitionByColumns(
      adapter,
      input.table,
      input.partitionBy,
      isCodeMode,
      0,
      tableMeta,
    );
    return { tableCheck, tableMeta, orderByExpr, sanitizedPartition };
  } catch (partErr: unknown) {
    if (!isCodeMode) {
      throw partErr;
    }
    const recovered = await recoverNativeRankPartitionErr(
      adapter,
      input,
      partErr,
    );
    const nextMeta = await loadWindowTableMetadataForCheck(
      adapter,
      recovered.tableCheck,
    );
    return {
      tableCheck: recovered.tableCheck,
      tableMeta: nextMeta,
      orderByExpr: recovered.orderByExpr,
      sanitizedPartition: "",
    };
  }
}

export async function resolveNativeRankTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeRankTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowRankInput;
  let unsplitTableCandidate: string | undefined;

  if (isCodeMode) {
    const prepared = await prepareCodeModeRankCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectStatsRankCandidate(sqliteAdapter, params);
  }

  const tableOutcome = await resolveRankTableCheck(
    adapter,
    input,
    unsplitTableCandidate,
    isCodeMode,
  );
  if (tableOutcome.kind === "recovered") {
    return tableOutcome.resolved;
  }
  let { tableCheck } = tableOutcome;
  let tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);

  let orderByExpr: string;
  try {
    orderByExpr = await validateOrderByColumns(
      adapter,
      input.table,
      input.orderBy,
      isCodeMode,
      0,
      tableMeta,
    );
  } catch (orderErr: unknown) {
    if (!isCodeMode) {
      throw orderErr;
    }
    const recovered = await recoverNativeRankOrderByErr(adapter, input, orderErr);
    if (recovered.tableCheck !== undefined) {
      tableCheck = recovered.tableCheck;
      tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);
    }
    orderByExpr = recovered.orderByExpr;
  }

  const resolvedPart = await resolveRankPartitionClause(
    adapter,
    input,
    tableCheck,
    tableMeta,
    orderByExpr,
    isCodeMode,
  );

  return {
    input,
    tableCheck: resolvedPart.tableCheck,
    tableMeta: resolvedPart.tableMeta,
    orderByExpr: resolvedPart.orderByExpr,
    sanitizedPartition: resolvedPart.sanitizedPartition,
  };
}
