/**
 * Shared Input Preprocessing & Explicit Schema Resolution for Cumulative Window Tools
 * (`sqlite_stats_windowRunningTotal`, `sqlite_stats_windowMovingAvg`, and native counterparts)
 *
 * Enforces `WindowRunningTotalValidationSchema` / `WindowMovingAvgValidationSchema`,
 * DB-aware dotted `table.column` splitting, and explicit `schema` validation
 * (`DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`).
 */

import {
  validateColumnExists,
  validateNumericColumn,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { resolveValueColumnWindowTarget } from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-preprocess.js";
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowMovingAvgValidationSchema,
  WindowRunningTotalValidationSchema,
  preprocessWindowMovingAvgPreSplit,
  preprocessWindowRunningTotalPreSplit,
  splitRowNumberDottedRef,
  wasCumulativeSelectColumnsSingleString,
  type WindowMovingAvgInput,
  type WindowRunningTotalInput,
} from "../../../schemas/stats/advanced.js";

export interface PreparedCumulativePreSplit {
  rec: Record<string, unknown>;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}

export async function prepareCumulativePreSplitRecord(
  adapter: SqliteAdapter,
  params: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): Promise<PreparedCumulativePreSplit> {
  const rawSelectColumnsWasSingleString =
    wasCumulativeSelectColumnsSingleString(params, methodName);
  const pre =
    methodName === "windowMovingAvg"
      ? preprocessWindowMovingAvgPreSplit(params)
      : preprocessWindowRunningTotalPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    if (methodName === "windowMovingAvg") {
      WindowMovingAvgValidationSchema.parse(params);
    } else {
      WindowRunningTotalValidationSchema.parse(params);
    }
    throw new ValidationError(
      `Invalid ${methodName} parameters`,
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";

  const splitRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const dbSplit = await resolveDottedWithOptionalSchema(
      adapter,
      rawVal.trim(),
      rec["schema"],
    );
    return dbSplit ?? splitRowNumberDottedRef(rawVal);
  };

  const splitOrderRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const trimmed = rawVal.trim();
    const modMatch =
      /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
        trimmed,
      );
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const dbSplit = await resolveDottedWithOptionalSchema(
      adapter,
      baseRef,
      rec["schema"],
    );
    if (dbSplit !== null) {
      return {
        table: dbSplit.table,
        column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
      };
    }
    return splitRowNumberDottedRef(rawVal);
  };

  const isTableUnset = isUnsetIdent(rec["table"]);
  const isColumnUnset = isUnsetIdent(rec["column"]);
  const isOrderUnset = isUnsetIdent(rec["orderBy"]);

  if (typeof rec["table"] === "string" && isColumnUnset) {
    const split = await splitRefWithDb(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "column";
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isTableUnset) {
    const split = await splitRefWithDb(rec["column"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    !isColumnUnset &&
    isOrderUnset
  ) {
    const split = await splitRefWithDb(rec["table"]);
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
    const split = await splitOrderRefWithDb(rec["orderBy"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  return {
    rec,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}

async function resolveSharedCumulativeTargetWithSchema(
  adapter: SqliteAdapter,
  input: WindowRunningTotalInput | WindowMovingAvgInput,
  prepared: Omit<PreparedCumulativePreSplit, "rec">,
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
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.column = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (
        prepared.unsplitTableCandidate !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            prepared.unsplitTableCandidate,
            "*",
          );
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError(
            `${prepared.unsplitMissingField}: Invalid input: expected string, received undefined`,
            "VALIDATION_ERROR",
          );
        }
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
  );
}

export async function resolveSharedRunningTotalInput(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowRunningTotalInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  const prepared = await prepareCumulativePreSplitRecord(
    adapter,
    params,
    "windowRunningTotal",
  );
  const input = WindowRunningTotalValidationSchema.parse(prepared.rec);
  const { tableCheck, resolvedCol } =
    await resolveSharedCumulativeTargetWithSchema(adapter, input, prepared);
  return { input, tableCheck, resolvedCol };
}

export async function resolveSharedMovingAvgInput(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowMovingAvgInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  const prepared = await prepareCumulativePreSplitRecord(
    adapter,
    params,
    "windowMovingAvg",
  );
  const input = WindowMovingAvgValidationSchema.parse(prepared.rec);
  const { tableCheck, resolvedCol } =
    await resolveSharedCumulativeTargetWithSchema(adapter, input, prepared);
  return { input, tableCheck, resolvedCol };
}
