/**
 * Input & Target Resolution for `sqlite_stats_windowRunningTotal` and
 * `sqlite_stats_windowMovingAvg`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import {
  validateColumnExists,
  validateNumericColumn,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { resolveValueColumnWindowTarget } from "./value-column-resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import {
  extractDirectCumulativeDottedContext,
  preprocessWindowMovingAvgDirectParams,
  preprocessWindowRunningTotalDirectParams,
} from "../../../schemas/stats/window-cumulative-direct-preprocess.js";
import {
  WindowMovingAvgValidationSchema,
  WindowRunningTotalValidationSchema,
  type WindowMovingAvgInput,
  type WindowRunningTotalInput,
} from "../../../schemas/stats/advanced.js";
import {
  prepareCodeModeStatsCumulativeCandidate,
  recoverStatsCumulativeExplicitSchemaErr,
} from "./cumulative-recovery.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

export interface PreparedCumulativePreSplit {
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}

async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal",
): Promise<WindowRunningTotalInput>;
async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowMovingAvg",
): Promise<WindowMovingAvgInput>;
async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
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
    if (dottedCol !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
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
        adapter,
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
    ? WindowMovingAvgValidationSchema.parse(candidateParams)
    : WindowRunningTotalValidationSchema.parse(candidateParams);
}

async function resolveSharedCumulativeTargetWithSchema(
  adapter: SqliteAdapter,
  input: WindowRunningTotalInput | WindowMovingAvgInput,
  prepared: PreparedCumulativePreSplit,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  if (input.schema !== undefined) {
    let tableCheck: { schema: string; table: string };
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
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
        return await recoverStatsCumulativeExplicitSchemaErr(
          adapter,
          input.schema,
          prepared.unsplitTableCandidate,
          prepared.unsplitMissingField,
          schemaErr,
        );
      }
      throw schemaErr;
    }
    const resolvedCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
    );
    await validateNumericColumn(adapter, input.table, resolvedCol);
    return { tableCheck, resolvedCol };
  }

  return resolveValueColumnWindowTarget(
    adapter,
    input,
    prepared.unsplitTableCandidate,
    prepared.unsplitMissingField,
    prepared.rawSelectColumnsWasSingleString,
    isCodeMode,
  );
}

export async function resolveSharedRunningTotalInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: WindowRunningTotalInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  let input: WindowRunningTotalInput;
  let prepared: PreparedCumulativePreSplit;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const codeModeRes = await prepareCodeModeStatsCumulativeCandidate(
      adapter,
      params,
      "windowRunningTotal",
    );
    input = codeModeRes.input;
    prepared = {
      unsplitTableCandidate: codeModeRes.unsplitTableCandidate,
      unsplitMissingField: codeModeRes.unsplitMissingField,
      rawSelectColumnsWasSingleString:
        codeModeRes.rawSelectColumnsWasSingleString,
    };
  } else {
    input = await prepareDirectStatsCumulativeCandidate(
      adapter,
      params,
      "windowRunningTotal",
    );
    prepared = {
      unsplitTableCandidate: undefined,
      unsplitMissingField: "column",
      rawSelectColumnsWasSingleString: false,
    };
  }

  const { tableCheck, resolvedCol } =
    await resolveSharedCumulativeTargetWithSchema(
      adapter,
      input,
      prepared,
      isCodeMode,
    );
  return { input, tableCheck, resolvedCol };
}

export async function resolveSharedMovingAvgInput(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: WindowMovingAvgInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  let input: WindowMovingAvgInput;
  let prepared: PreparedCumulativePreSplit;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const codeModeRes = await prepareCodeModeStatsCumulativeCandidate(
      adapter,
      params,
      "windowMovingAvg",
    );
    input = codeModeRes.input;
    prepared = {
      unsplitTableCandidate: codeModeRes.unsplitTableCandidate,
      unsplitMissingField: codeModeRes.unsplitMissingField,
      rawSelectColumnsWasSingleString:
        codeModeRes.rawSelectColumnsWasSingleString,
    };
  } else {
    input = await prepareDirectStatsCumulativeCandidate(
      adapter,
      params,
      "windowMovingAvg",
    );
    prepared = {
      unsplitTableCandidate: undefined,
      unsplitMissingField: "column",
      rawSelectColumnsWasSingleString: false,
    };
  }

  const { tableCheck, resolvedCol } =
    await resolveSharedCumulativeTargetWithSchema(
      adapter,
      input,
      prepared,
      isCodeMode,
    );
  return { input, tableCheck, resolvedCol };
}
