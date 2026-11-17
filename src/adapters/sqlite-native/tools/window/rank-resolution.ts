/**
 * Input & Target Resolution for `sqlite_window_rank`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import type { WindowRankInput } from "../../../sqlite/schemas/stats/window-rank.js";
import {
  extractDirectRankDottedContext,
  preprocessWindowRankDirectParams,
} from "../../../sqlite/schemas/stats/window-rank-direct-preprocess.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { RankValidationSchema } from "./schemas.js";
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

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function prepareDirectNativeRankCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<WindowRankInput> {
  const directPre = preprocessWindowRankDirectParams(params);
  if (directPre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowRank parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  let candidateParams: unknown = directPre;

  const { hasTable, schemaHint, dottedOrderBy } =
    extractDirectRankDottedContext(params);

  if (
    !hasTable &&
    dottedOrderBy !== undefined &&
    isRecord(directPre) &&
    !dottedOrderBy.includes(",")
  ) {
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

  return RankValidationSchema.parse(candidateParams);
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
    input = await prepareDirectNativeRankCandidate(adapter, params);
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
