/**
 * Input & Target Resolution for `sqlite_window_row_number`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessWindowRowNumberDirectBase } from "../../../sqlite/schemas/stats/window-row-number-direct-preprocess.js";
import type { WindowRowNumberInput } from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { RowNumberValidationSchema } from "./schemas.js";
import {
  loadWindowTableMetadataForCheck,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./helpers.js";
import {
  prepareCodeModeRowNumberCandidate,
  recoverNativeRowNumberExplicitSchemaErr,
  recoverNativeRowNumberOrderByErr,
  recoverNativeRowNumberPartitionErr,
  recoverNativeRowNumberTableLookup,
} from "./row-number-recovery.js";

export interface ResolvedNativeRowNumberTarget {
  input: WindowRowNumberInput;
  effectiveTable: string;
  tableCheck: { schema?: string; table: string };
  tableMeta?: WindowTableMetadata;
  orderByExpr: string;
  sanitizedPartition: string;
}

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function prepareDirectNativeRowNumberCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<WindowRowNumberInput> {
  let candidateParams: unknown = params;
  const directPre = preprocessWindowRowNumberDirectBase(params);

  if (
    isRecord(directPre) &&
    directPre["table"] === undefined &&
    typeof directPre["orderBy"] === "string" &&
    directPre["orderBy"].includes(".") &&
    !directPre["orderBy"].includes(",")
  ) {
    const trimmed = directPre["orderBy"].trim();
    const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    const split = await resolveDottedWithOptionalSchema(
      asSqliteAdapter(adapter),
      baseRef,
      schemaHint,
      false,
    );
    if (split !== null) {
      candidateParams = {
        ...directPre,
        table: split.table,
        orderBy: modSuffix ? `${split.column} ${modSuffix}` : split.column,
      };
    }
  }

  return RowNumberValidationSchema.parse(candidateParams);
}

async function resolveRowNumberTableCheck(
  adapter: NativeSqliteAdapter,
  input: WindowRowNumberInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<
  | { kind: "recovered"; resolved: ResolvedNativeRowNumberTarget }
  | {
      kind: "resolved";
      effectiveTable: string;
      effectiveOrderBy: string;
      effectivePartitionBy: string | undefined;
      tableCheck: { schema?: string; table: string };
    }
> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const effectiveTable = input.table;
  const effectiveOrderBy = input.orderBy;
  const effectivePartitionBy = input.partitionBy;

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        effectiveTable,
        effectiveOrderBy,
        isCodeMode,
      );
      const nextTable = explicitTarget.effectiveTable;
      const nextOrderBy =
        explicitTarget.effectiveColumn ?? effectiveOrderBy;
      return {
        kind: "resolved",
        effectiveTable: nextTable,
        effectiveOrderBy: nextOrderBy,
        effectivePartitionBy,
        tableCheck: explicitTarget.tableCheck,
      };
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        const resolved = await recoverNativeRowNumberExplicitSchemaErr(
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
      effectiveTable,
      isCodeMode,
    );
    return {
      kind: "resolved",
      effectiveTable,
      effectiveOrderBy,
      effectivePartitionBy,
      tableCheck,
    };
  } catch (err: unknown) {
    if (!isCodeMode) {
      throw err;
    }
    const recovered = await recoverNativeRowNumberTableLookup(
      adapter,
      { effectiveTable, effectiveOrderBy, effectivePartitionBy },
      unsplitTableCandidate,
      err,
    );
    return { kind: "resolved", ...recovered };
  }
}

async function resolveRowNumberOrderClause(
  adapter: NativeSqliteAdapter,
  state: {
    effectiveTable: string;
    effectiveOrderBy: string;
    effectivePartitionBy: string | undefined;
    tableCheck: { schema?: string; table: string };
  },
  isCodeMode: boolean,
): Promise<{
  effectiveTable: string;
  effectiveOrderBy: string;
  effectivePartitionBy: string | undefined;
  tableCheck: { schema?: string; table: string };
  tableMeta?: WindowTableMetadata;
  orderByExpr: string;
}> {
  const initialMeta = await loadWindowTableMetadataForCheck(
    adapter,
    state.tableCheck,
  );
  try {
    const orderByExpr = await validateOrderByColumns(
      adapter,
      state.effectiveTable,
      state.effectiveOrderBy,
      isCodeMode,
      0,
      initialMeta,
    );
    return { ...state, tableMeta: initialMeta, orderByExpr };
  } catch (orderErr: unknown) {
    if (!isCodeMode) {
      throw orderErr;
    }
    const recovered = await recoverNativeRowNumberOrderByErr(
      adapter,
      state.effectiveTable,
      state.effectiveOrderBy,
      state.effectivePartitionBy,
      orderErr,
    );
    const recoveredMeta = await loadWindowTableMetadataForCheck(
      adapter,
      recovered.tableCheck,
    );
    return { ...recovered, tableMeta: recoveredMeta };
  }
}

export async function resolveNativeRowNumberTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeRowNumberTarget> {
  let input: WindowRowNumberInput;
  let unsplitTableCandidate: string | undefined;

  if (isCodeMode) {
    const prepared = await prepareCodeModeRowNumberCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectNativeRowNumberCandidate(adapter, params);
  }

  const tableOutcome = await resolveRowNumberTableCheck(
    adapter,
    input,
    unsplitTableCandidate,
    isCodeMode,
  );
  if (tableOutcome.kind === "recovered") {
    return tableOutcome.resolved;
  }

  const ordered = await resolveRowNumberOrderClause(
    adapter,
    tableOutcome,
    isCodeMode,
  );
  let { effectiveTable, tableCheck, tableMeta, orderByExpr } = ordered;
  const { effectiveOrderBy, effectivePartitionBy } = ordered;

  let sanitizedPartition = "";
  if (effectivePartitionBy !== undefined && effectivePartitionBy !== "") {
    try {
      sanitizedPartition = await validatePartitionByColumns(
        adapter,
        effectiveTable,
        effectivePartitionBy,
        isCodeMode,
        0,
        tableMeta,
      );
    } catch (partErr: unknown) {
      if (!isCodeMode) {
        throw partErr;
      }
      const recovered = await recoverNativeRowNumberPartitionErr(
        adapter,
        effectiveTable,
        effectiveOrderBy,
        effectivePartitionBy,
        partErr,
      );
      effectiveTable = recovered.effectiveTable;
      tableCheck = recovered.tableCheck;
      tableMeta = await loadWindowTableMetadataForCheck(adapter, tableCheck);
      orderByExpr = recovered.orderByExpr;
      sanitizedPartition = recovered.sanitizedPartition;
    }
  }

  return {
    input,
    effectiveTable,
    tableCheck,
    ...(tableMeta !== undefined ? { tableMeta } : {}),
    orderByExpr,
    sanitizedPartition,
  };
}
