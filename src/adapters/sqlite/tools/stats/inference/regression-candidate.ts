/**
 * Code Mode Candidate Preparation for sqlite_stats_regression
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { parseRegressionColumnsList } from "../../../schemas/stats/outliers-reg-preprocess.js";
import {
  RegressionCodeModeValidationSchema,
  preprocessRegressionCodeModePreSplit,
} from "../../../schemas/stats.js";
import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import { splitDottedTableColumn, validateTableExists } from "../helpers.js";

const isUnsetRegStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

const isMainOrTemp = (s: string): boolean =>
  ["main", "temp"].includes(
    s.replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
  );

async function isSchemaPrefixFor(
  adapter: SqliteAdapter,
  prefix: string,
  tbl: string,
): Promise<boolean> {
  try {
    await validateTableExists(adapter, `${prefix}.${tbl}`, true);
    return true;
  } catch {
    return false;
  }
}

function applyRegressionColumnsList(rec: Record<string, unknown>): void {
  if (rec["columns"] === undefined || rec["columns"] === null) return;
  const parsedCols = parseRegressionColumnsList(rec["columns"]);
  const hasTbl = typeof rec["table"] === "string" && !isUnsetRegStr(rec["table"]);
  const hasXCol =
    typeof rec["xColumn"] === "string" && !isUnsetRegStr(rec["xColumn"]);
  const hasYCol =
    typeof rec["yColumn"] === "string" && !isUnsetRegStr(rec["yColumn"]);
  if (parsedCols !== null && parsedCols.length === 2) {
    if (!hasXCol) rec["xColumn"] = parsedCols[0];
    if (!hasYCol) rec["yColumn"] = parsedCols[1];
    Reflect.deleteProperty(rec, "columns");
    return;
  }
  if (
    !hasTbl &&
    !hasXCol &&
    !hasYCol &&
    parsedCols !== null &&
    parsedCols.length === 3
  ) {
    rec["table"] = parsedCols[0];
    rec["xColumn"] = parsedCols[1];
    rec["yColumn"] = parsedCols[2];
    Reflect.deleteProperty(rec, "columns");
    return;
  }
  if (!hasXCol || !hasYCol) {
    throw new ValidationError(
      "'columns' must contain exactly 2 column names for regression",
      "VALIDATION_ERROR",
    );
  }
  Reflect.deleteProperty(rec, "columns");
}

async function resolveWithHint(
  adapter: SqliteAdapter,
  rawRef: string,
  schemaHint: unknown,
): Promise<{ table: string; column: string } | null> {
  return (
    (await resolveDottedWithOptionalSchema(adapter, rawRef, schemaHint)) ??
    splitDottedTableColumn(rawRef) ??
    splitDottedTableColumn(unquoteIdentifier(rawRef))
  );
}

async function resolveRegressionXPresentSplit(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  rawTable: string,
  rawXCol: string,
): Promise<string | undefined> {
  const resolvedTblSplit = await resolveDottedWithOptionalSchema(
    adapter,
    rawTable,
    rec["schema"],
  );
  const resolvedXSplit =
    resolvedTblSplit === null && rawXCol.includes(".")
      ? await resolveDottedWithOptionalSchema(adapter, rawXCol, rec["schema"])
      : null;

  if (
    resolvedXSplit !== null &&
    !isMainOrTemp(rawTable) &&
    !(await isSchemaPrefixFor(adapter, rawTable, resolvedXSplit.table))
  ) {
    rec["yColumn"] = resolvedXSplit.column;
    rec["xColumn"] = rawTable;
    rec["table"] = resolvedXSplit.table;
    return undefined;
  }

  const split =
    resolvedTblSplit ??
    splitDottedTableColumn(rawTable) ??
    splitDottedTableColumn(unquoteIdentifier(rawTable));
  if (split !== null && !isMainOrTemp(split.table)) {
    rec["table"] = split.table;
    rec["yColumn"] = rawXCol;
    rec["xColumn"] = split.column;
    return rawTable;
  }

  if (split === null && rawXCol.includes(".") && !isMainOrTemp(rawTable)) {
    const splitX =
      splitDottedTableColumn(rawXCol) ??
      splitDottedTableColumn(unquoteIdentifier(rawXCol));
    if (
      splitX !== null &&
      !(await isSchemaPrefixFor(adapter, rawTable, splitX.table))
    ) {
      rec["yColumn"] = splitX.column;
      rec["xColumn"] = rawTable;
      rec["table"] = splitX.table;
    }
  }
  return undefined;
}

async function resolveRegressionCandidateSplits(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<string | undefined> {
  let unsplitTableCandidate: string | undefined;
  if (
    typeof rec["table"] === "string" &&
    isUnsetRegStr(rec["xColumn"]) &&
    isUnsetRegStr(rec["yColumn"])
  ) {
    const parsedFromTable = parseRegressionColumnsList(rec["table"]);
    if (parsedFromTable !== null && parsedFromTable.length === 2) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = undefined;
      rec["xColumn"] = parsedFromTable[0];
      rec["yColumn"] = parsedFromTable[1];
    }
  }

  const hasTable =
    typeof rec["table"] === "string" && !isUnsetRegStr(rec["table"]);
  if (!hasTable) {
    if (typeof rec["xColumn"] === "string" && rec["xColumn"].includes(".")) {
      const split = await resolveWithHint(adapter, rec["xColumn"], rec["schema"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["xColumn"] = split.column;
      }
    } else if (
      typeof rec["yColumn"] === "string" &&
      rec["yColumn"].includes(".")
    ) {
      const split = await resolveWithHint(adapter, rec["yColumn"], rec["schema"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["yColumn"] = split.column;
      }
    }
    return unsplitTableCandidate;
  }

  if (
    typeof rec["table"] === "string" &&
    isUnsetRegStr(rec["xColumn"]) &&
    typeof rec["yColumn"] === "string" &&
    !isUnsetRegStr(rec["yColumn"])
  ) {
    const split = await resolveWithHint(adapter, rec["table"], rec["schema"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["xColumn"] = split.column;
    }
    return unsplitTableCandidate;
  }

  if (
    typeof rec["table"] === "string" &&
    typeof rec["xColumn"] === "string" &&
    !isUnsetRegStr(rec["xColumn"]) &&
    isUnsetRegStr(rec["yColumn"])
  ) {
    return (
      (await resolveRegressionXPresentSplit(
        adapter,
        rec,
        rec["table"],
        rec["xColumn"],
      )) ?? unsplitTableCandidate
    );
  }

  return unsplitTableCandidate;
}

/** Prepare Code Mode candidate parameters for `sqlite_stats_regression`. */
export async function prepareRegressionCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  rec: Record<string, unknown>;
  unsplitTableCandidate: string | undefined;
}> {
  if (hasDeepDirtyStatsValue(params, true)) {
    RegressionCodeModeValidationSchema.parse(INVALID_STATS_INPUT);
    throw new ValidationError(
      "Invalid regression parameters",
      "VALIDATION_ERROR",
    );
  }
  const pre = preprocessRegressionCodeModePreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    RegressionCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid regression parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec = copySafeOwnStatsProps(pre);
  applyRegressionColumnsList(rec);
  const unsplitTableCandidate = await resolveRegressionCandidateSplits(
    adapter,
    rec,
  );
  return { rec, unsplitTableCandidate };
}
