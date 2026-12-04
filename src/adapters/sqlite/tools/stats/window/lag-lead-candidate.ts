/**
 * Code Mode Candidate Preparation for sqlite_stats_windowLagLead
 */

import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowLagLeadCodeModePostPreprocessSchema,
  WindowLagLeadCodeModeValidationSchema,
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  splitRowNumberDottedRef,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "../../../schemas/stats/advanced.js";

async function splitLagLeadRefWithDb(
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

async function splitLagLeadOrderRefWithDb(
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

async function resolveLagLeadCandidateSplits(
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
    const split = await splitLagLeadRefWithDb(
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
    const split = await splitLagLeadRefWithDb(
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
    const split = await splitLagLeadRefWithDb(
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
    const split = await splitLagLeadOrderRefWithDb(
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
 * Prepare and validate Code Mode inputs for `sqlite_stats_windowLagLead`.
 */
export async function prepareCodeModeStatsLagLeadCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowLagLeadInput;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}> {
  const pre = preprocessWindowLagLeadPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    WindowLagLeadCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowLagLead parameters",
      "VALIDATION_ERROR",
    );
  }

  const rawSelectColumnsWasSingleString =
    wasLagLeadSelectColumnsSingleString(params) ||
    wasLagLeadSelectColumnsSingleString(pre);
  const rec: Record<string, unknown> = { ...pre };
  const { unsplitTableCandidate, unsplitMissingField } =
    await resolveLagLeadCandidateSplits(adapter, rec);

  const expanded = preprocessWindowLagLeadInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  const input = WindowLagLeadCodeModePostPreprocessSchema.parse(expanded);
  return {
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}
