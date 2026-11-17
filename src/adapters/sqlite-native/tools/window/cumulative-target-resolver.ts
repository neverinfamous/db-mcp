/**
 * Input & Target Resolution for Native SQLite cumulative window tools
 * (`sqlite_window_running_total` and `sqlite_window_moving_avg`).
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type {
  WindowMovingAvgInput,
  WindowRunningTotalInput,
} from "../../../sqlite/schemas/stats/advanced.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import {
  extractDirectCumulativeDottedContext,
  preprocessWindowMovingAvgDirectParams,
  preprocessWindowRunningTotalDirectParams,
} from "../../../sqlite/schemas/stats/window-cumulative-direct-preprocess.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import {
  prepareCodeModeStatsCumulativeCandidate,
  type PreparedCumulativeCodeMode,
} from "../../../sqlite/tools/stats/window/cumulative-recovery.js";
import {
  MovingAverageValidationSchema,
  RunningTotalValidationSchema,
} from "./schemas.js";
import {
  recoverNativeCumulativeColumnErr,
  recoverNativeCumulativeExplicitSchemaErr,
  recoverNativeCumulativeTableLookup,
  type CumulativeWindowTargetInput,
} from "./cumulative-recovery.js";
import {
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateNumericColumn,
  validateWindowTableExists,
} from "./helpers.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

export type { CumulativeWindowTargetInput } from "./cumulative-recovery.js";

export interface ResolvedCumulativeWindowTarget {
  tableCheck: { schema?: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

async function prepareDirectNativeCumulativeCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal",
): Promise<WindowRunningTotalInput>;
async function prepareDirectNativeCumulativeCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
  methodName: "windowMovingAvg",
): Promise<WindowMovingAvgInput>;
async function prepareDirectNativeCumulativeCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): Promise<WindowRunningTotalInput | WindowMovingAvgInput> {
  const directPre =
    methodName === "windowMovingAvg"
      ? preprocessWindowMovingAvgDirectParams(params)
      : preprocessWindowRunningTotalDirectParams(params);
  if (directPre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      `Invalid ${methodName} parameters: expected plain object with valid values`,
      "VALIDATION_ERROR",
    );
  }
  let candidateParams: unknown = directPre;

  const { hasTable, schemaHint, dottedCol, dottedOrderBy } =
    extractDirectCumulativeDottedContext(params);

  if (!hasTable && isRecord(directPre)) {
    const sqliteAdapter = asSqliteAdapter(adapter);
    if (dottedCol !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        sqliteAdapter,
        dottedCol.trim(),
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
      }
    } else if (dottedOrderBy !== undefined && !dottedOrderBy.includes(",")) {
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
        sqliteAdapter,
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

  return methodName === "windowMovingAvg"
    ? MovingAverageValidationSchema.parse(candidateParams)
    : RunningTotalValidationSchema.parse(candidateParams);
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
    const input = await prepareDirectNativeCumulativeCandidate(
      adapter,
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
    const input = await prepareDirectNativeCumulativeCandidate(
      adapter,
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
  let tableCheck: { schema?: string; table: string } | undefined;
  if (input.schema !== undefined) {
    const sqliteAdapter = asSqliteAdapter(adapter);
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
      tableCheck = await recoverNativeCumulativeTableLookup(
        adapter,
        input,
        preprocessed,
        err,
      );
    }
  }

  tableCheck ??= await validateWindowTableExists(
    adapter,
    input.table,
    isCodeMode,
  );
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
    );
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
    tableCheck = colRecovered.tableCheck ?? tableCheck;
    resolvedCol = colRecovered.resolvedCol;
  }

  await validateNumericColumn(adapter, input.table, resolvedCol);
  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
  );
  const sanitizedPartition = input.partitionBy
    ? await validatePartitionByColumns(adapter, input.table, input.partitionBy)
    : "";

  return {
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
