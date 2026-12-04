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
import { isRecord } from "../../../../../utils/type-guards.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";
import { isBlankIdentifierValue } from "../../../../../utils/zod-helpers.js";
import {
  preprocessWindowMovingAvgDirectBase,
  preprocessWindowRunningTotalDirectBase,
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

export interface PreparedCumulativePreSplit {
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}

/**
 * Resolve omitted-`table` dotted `column` / `orderBy` references for Direct MCP
 * cumulative window tools (`running_total`, `moving_avg`) after alias
 * normalization without overwriting blank canonical overrides.
 */
export async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal",
): Promise<WindowRunningTotalInput>;
export async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowMovingAvg",
): Promise<WindowMovingAvgInput>;
export async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): Promise<WindowRunningTotalInput | WindowMovingAvgInput>;
export async function prepareDirectStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): Promise<WindowRunningTotalInput | WindowMovingAvgInput> {
  let candidateParams: unknown = params;
  const directPre =
    methodName === "windowMovingAvg"
      ? preprocessWindowMovingAvgDirectBase(params)
      : preprocessWindowRunningTotalDirectBase(params);

  if (isRecord(directPre) && directPre["table"] === undefined) {
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    let resolvedFromDotted = false;

    if (
      typeof directPre["column"] === "string" &&
      directPre["column"].includes(".") &&
      !isBlankIdentifierValue(directPre["column"])
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column"].trim(),
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
        resolvedFromDotted = true;
      }
    }

    if (
      !resolvedFromDotted &&
      typeof directPre["orderBy"] === "string" &&
      directPre["orderBy"].includes(".") &&
      !directPre["orderBy"].includes(",") &&
      !isBlankIdentifierValue(directPre["orderBy"])
    ) {
      const trimmed = directPre["orderBy"].trim();
      const modSplit = splitTrailingOrderByModifier(trimmed);
      const modSuffix =
        modSplit.modifier !== "" ? modSplit.modifier.trimStart() : undefined;
      const baseRef = modSuffix !== undefined ? modSplit.base.trim() : trimmed;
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
      isCodeMode,
    );
    await validateNumericColumn(adapter, input.table, resolvedCol, isCodeMode);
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
