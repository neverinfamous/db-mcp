/**
 * Input & Target Resolution for `sqlite_window_row_number`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  extractDirectRowNumberDottedContext,
  preprocessWindowRowNumberDirectParams,
} from "../../../sqlite/schemas/stats/window-row-number-direct-preprocess.js";
import type { WindowRowNumberInput } from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { RowNumberValidationSchema } from "./schemas.js";
import {
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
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

  const { hasTable, schemaHint, dottedOrderBy } =
    extractDirectRowNumberDottedContext(params);

  if (
    !hasTable &&
    dottedOrderBy !== undefined &&
    !dottedOrderBy.includes(",")
  ) {
    const directPre = preprocessWindowRowNumberDirectParams(params);
    if (isRecord(directPre)) {
      const trimmed = dottedOrderBy.trim();
      const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
      const directOrderStr =
        typeof directPre["orderBy"] === "string"
          ? directPre["orderBy"].trim()
          : "";
      const directModSuffix = ORDER_MODIFIER_RE.exec(directOrderStr)?.[1];
      const modSuffix = modMatch?.[1] ?? directModSuffix;
      const baseRef = modMatch
        ? trimmed.slice(0, modMatch.index).trim()
        : trimmed;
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
  }

  return RowNumberValidationSchema.parse(candidateParams);
}

export async function resolveNativeRowNumberTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeRowNumberTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowRowNumberInput;
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCodeModeRowNumberCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectNativeRowNumberCandidate(adapter, params);
  }

  let effectiveTable = input.table;
  let effectiveOrderBy = input.orderBy;
  let effectivePartitionBy = input.partitionBy;
  let tableCheck: { schema?: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        input.schema,
        effectiveTable,
        effectiveOrderBy,
        isCodeMode,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveOrderBy = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverNativeRowNumberExplicitSchemaErr(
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
        effectiveTable,
        isCodeMode,
      );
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
      effectiveTable = recovered.effectiveTable;
      effectiveOrderBy = recovered.effectiveOrderBy;
      effectivePartitionBy = recovered.effectivePartitionBy;
      tableCheck = recovered.tableCheck;
    }
  }

  let orderByExpr: string;
  try {
    orderByExpr = await validateOrderByColumns(
      adapter,
      effectiveTable,
      effectiveOrderBy,
    );
  } catch (orderErr: unknown) {
    if (!isCodeMode) {
      throw orderErr;
    }
    const recovered = await recoverNativeRowNumberOrderByErr(
      adapter,
      effectiveTable,
      effectiveOrderBy,
      effectivePartitionBy,
      orderErr,
    );
    effectiveTable = recovered.effectiveTable;
    effectiveOrderBy = recovered.effectiveOrderBy;
    effectivePartitionBy = recovered.effectivePartitionBy;
    tableCheck = recovered.tableCheck;
    orderByExpr = recovered.orderByExpr;
  }

  let sanitizedPartition = "";
  if (effectivePartitionBy !== undefined && effectivePartitionBy !== "") {
    try {
      sanitizedPartition = await validatePartitionByColumns(
        adapter,
        effectiveTable,
        effectivePartitionBy,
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
      orderByExpr = recovered.orderByExpr;
      sanitizedPartition = recovered.sanitizedPartition;
    }
  }

  return {
    input,
    effectiveTable,
    tableCheck,
    orderByExpr,
    sanitizedPartition,
  };
}
