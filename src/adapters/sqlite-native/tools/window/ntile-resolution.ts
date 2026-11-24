/**
 * Input & Target Resolution for `sqlite_window_ntile`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import type { WindowNtileInput } from "../../../sqlite/schemas/stats/window-ntile.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { prepareDirectStatsNtileCandidate } from "../../../sqlite/tools/stats/window/resolution.js";
import {
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";
import {
  prepareCodeModeNtileCandidate,
  recoverNativeNtileExplicitSchemaErr,
  recoverNativeNtileOrderErr,
  recoverNativeNtilePartitionErr,
  recoverNativeNtileTableLookup,
} from "./ntile-recovery.js";

export interface ResolvedNativeNtileTarget {
  input: WindowNtileInput;
  tableCheck: { schema?: string; table: string };
  orderByExpr: string;
  sanitizedPartition: string;
}

async function resolveNtileTableCheck(
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<
  | { kind: "recovered"; resolved: ResolvedNativeNtileTarget }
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
        const resolved = await recoverNativeNtileExplicitSchemaErr(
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
    const tableCheck = await recoverNativeNtileTableLookup(
      adapter,
      input,
      unsplitTableCandidate,
      err,
    );
    return { kind: "resolved", tableCheck };
  }
}

export async function resolveNativeNtileTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeNtileTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowNtileInput;
  let unsplitTableCandidate: string | undefined;

  if (isCodeMode) {
    const prepared = await prepareCodeModeNtileCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectStatsNtileCandidate(sqliteAdapter, params);
  }

  const tableOutcome = await resolveNtileTableCheck(
    adapter,
    input,
    unsplitTableCandidate,
    isCodeMode,
  );
  if (tableOutcome.kind === "recovered") {
    return tableOutcome.resolved;
  }
  let { tableCheck } = tableOutcome;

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
    const recovered = await recoverNativeNtileOrderErr(adapter, input, orderErr);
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
      const recovered = await recoverNativeNtilePartitionErr(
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
