/**
 * Code Mode input preparation and explicit-schema recovery helpers for
 * `sqlite_stats_windowRunningTotal` and `sqlite_stats_windowMovingAvg`
 * (and native counterparts).
 */

import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowMovingAvgCodeModePostPreprocessSchema,
  WindowMovingAvgCodeModeValidationSchema,
  WindowRunningTotalCodeModePostPreprocessSchema,
  WindowRunningTotalCodeModeValidationSchema,
  preprocessWindowMovingAvgInput,
  preprocessWindowMovingAvgPreSplit,
  preprocessWindowRunningTotalInput,
  preprocessWindowRunningTotalPreSplit,
  splitRowNumberDottedRef,
  wasCumulativeSelectColumnsSingleString,
  type WindowMovingAvgInput,
  type WindowRunningTotalInput,
} from "../../../schemas/stats/advanced.js";

export interface PreparedCumulativeCodeMode<TInput> {
  input: TInput;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}

async function splitCumulativeRefWithDb(
  adapter: SqliteAdapter,
  rawVal: string,
  schemaHint: unknown,
): Promise<{ table: string; column: string } | null> {
  const dbSplit = await resolveDottedWithOptionalSchema(
    adapter,
    rawVal.trim(),
    schemaHint,
  );
  return dbSplit ?? splitRowNumberDottedRef(rawVal);
}

async function splitCumulativeOrderRefWithDb(
  adapter: SqliteAdapter,
  rawVal: string,
  schemaHint: unknown,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawVal.trim();
  const modSplit = splitTrailingOrderByModifier(trimmed);
  const modSuffix =
    modSplit.modifier !== "" ? modSplit.modifier.trimStart() : undefined;
  const baseRef = modSuffix !== undefined ? modSplit.base.trim() : trimmed;
  const dbSplit = await resolveDottedWithOptionalSchema(
    adapter,
    baseRef,
    schemaHint,
  );
  if (dbSplit !== null) {
    return {
      table: dbSplit.table,
      column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
    };
  }
  return splitRowNumberDottedRef(rawVal);
}

async function resolveCumulativeCandidateSplits(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<{
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
}> {
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";

  const isTableUnset = isUnsetIdent(rec["table"]);
  const isColumnUnset = isUnsetIdent(rec["column"]);
  const isOrderUnset = isUnsetIdent(rec["orderBy"]);

  if (typeof rec["table"] === "string" && isColumnUnset) {
    const split = await splitCumulativeRefWithDb(
      adapter,
      rec["table"],
      rec["schema"],
    );
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "column";
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isTableUnset) {
    const split = await splitCumulativeRefWithDb(
      adapter,
      rec["column"],
      rec["schema"],
    );
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    !isColumnUnset &&
    isOrderUnset
  ) {
    const split = await splitCumulativeRefWithDb(
      adapter,
      rec["table"],
      rec["schema"],
    );
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "orderBy";
      rec["table"] = split.table;
      rec["orderBy"] = rec["column"];
      rec["column"] = split.column;
    }
  }

  if (
    typeof rec["orderBy"] === "string" &&
    !rec["orderBy"].includes(",") &&
    isUnsetIdent(rec["table"])
  ) {
    const split = await splitCumulativeOrderRefWithDb(
      adapter,
      rec["orderBy"],
      rec["schema"],
    );
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }
  return { unsplitTableCandidate, unsplitMissingField };
}

/**
 * Prepare and validate Code Mode inputs for `windowRunningTotal` / `windowMovingAvg`.
 */
export async function prepareCodeModeStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal",
): Promise<PreparedCumulativeCodeMode<WindowRunningTotalInput>>;
export async function prepareCodeModeStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowMovingAvg",
): Promise<PreparedCumulativeCodeMode<WindowMovingAvgInput>>;
export async function prepareCodeModeStatsCumulativeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): Promise<
  PreparedCumulativeCodeMode<WindowRunningTotalInput | WindowMovingAvgInput>
> {
  const rawSelectColumnsWasSingleString =
    wasCumulativeSelectColumnsSingleString(params, methodName);
  const pre =
    methodName === "windowMovingAvg"
      ? preprocessWindowMovingAvgPreSplit(params)
      : preprocessWindowRunningTotalPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      `Invalid ${methodName} parameters: expected plain object with valid values`,
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    if (methodName === "windowMovingAvg") {
      WindowMovingAvgCodeModeValidationSchema.parse(params);
    } else {
      WindowRunningTotalCodeModeValidationSchema.parse(params);
    }
    throw new ValidationError(
      `Invalid ${methodName} parameters`,
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  const { unsplitTableCandidate, unsplitMissingField } =
    await resolveCumulativeCandidateSplits(adapter, rec);

  const expanded =
    methodName === "windowMovingAvg"
      ? preprocessWindowMovingAvgInput(rec)
      : preprocessWindowRunningTotalInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      `Invalid ${methodName} parameters: expected plain object with valid values`,
      "VALIDATION_ERROR",
    );
  }
  const input =
    methodName === "windowMovingAvg"
      ? WindowMovingAvgCodeModePostPreprocessSchema.parse(expanded)
      : WindowRunningTotalCodeModePostPreprocessSchema.parse(expanded);

  return {
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `table.column` was split.
 */
export async function recoverStatsCumulativeExplicitSchemaErr(
  adapter: SqliteAdapter,
  schemaInput: string,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schemaInput,
        unsplitTableCandidate,
        "*",
        true,
      );
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        `${unsplitMissingField}: Invalid input: expected string, received undefined`,
        "VALIDATION_ERROR",
      );
    }
  }
  throw schemaErr;
}
