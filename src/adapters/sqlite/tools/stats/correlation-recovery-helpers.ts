/**
 * Code Mode Candidate Preparation Helpers for sqlite_stats_correlation
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { parseCorrelationColumnsList } from "../../schemas/stats/percentile-corr-preprocess.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import { splitDottedTableColumn, validateTableExists } from "./helpers.js";

export const isUnsetCorrStr = (v: unknown): boolean =>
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

export function applyCorrelationColumnsList(
  rec: Record<string, unknown>,
): void {
  if (rec["columns"] === undefined || rec["columns"] === null) return;
  const parsedCols = parseCorrelationColumnsList(rec["columns"]);
  const hasCol1 =
    typeof rec["column1"] === "string" && !isUnsetCorrStr(rec["column1"]);
  const hasCol2 =
    typeof rec["column2"] === "string" && !isUnsetCorrStr(rec["column2"]);
  if (parsedCols !== null && parsedCols.length === 2) {
    if (!hasCol1) rec["column1"] = parsedCols[0];
    if (!hasCol2) rec["column2"] = parsedCols[1];
    Reflect.deleteProperty(rec, "columns");
    return;
  }
  if (!hasCol1 || !hasCol2) {
    throw new ValidationError(
      "'columns' must contain exactly 2 column names for correlation",
      "VALIDATION_ERROR",
    );
  }
  Reflect.deleteProperty(rec, "columns");
}

async function resolveCorrWithHint(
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

export async function splitCorrelationMissingTableOrCol1(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<string | undefined> {
  const hasTable =
    typeof rec["table"] === "string" && !isUnsetCorrStr(rec["table"]);
  if (!hasTable) {
    if (typeof rec["column1"] === "string" && rec["column1"].includes(".")) {
      const split = await resolveCorrWithHint(
        adapter,
        rec["column1"],
        rec["schema"],
      );
      if (split !== null) {
        rec["table"] = split.table;
        rec["column1"] = split.column;
      }
    } else if (
      typeof rec["column2"] === "string" &&
      rec["column2"].includes(".")
    ) {
      const split = await resolveCorrWithHint(
        adapter,
        rec["column2"],
        rec["schema"],
      );
      if (split !== null) {
        rec["table"] = split.table;
        rec["column2"] = split.column;
      }
    }
    return undefined;
  }
  if (
    typeof rec["table"] === "string" &&
    isUnsetCorrStr(rec["column1"]) &&
    typeof rec["column2"] === "string" &&
    !isUnsetCorrStr(rec["column2"])
  ) {
    const split = await resolveCorrWithHint(adapter, rec["table"], rec["schema"]);
    if (split !== null) {
      const unsplit = rec["table"];
      rec["table"] = split.table;
      rec["column1"] = split.column;
      return unsplit;
    }
  }
  return undefined;
}

export async function splitCorrelationWithCol1Only(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<string | undefined> {
  if (
    typeof rec["table"] !== "string" ||
    typeof rec["column1"] !== "string" ||
    isUnsetCorrStr(rec["column1"]) ||
    !isUnsetCorrStr(rec["column2"])
  ) {
    return undefined;
  }
  const resolvedTblSplit = await resolveDottedWithOptionalSchema(
    adapter,
    rec["table"],
    rec["schema"],
  );
  const resolvedCol1Split =
    resolvedTblSplit === null && rec["column1"].includes(".")
      ? await resolveDottedWithOptionalSchema(
          adapter,
          rec["column1"],
          rec["schema"],
        )
      : null;
  if (
    resolvedCol1Split !== null &&
    !isMainOrTemp(rec["table"]) &&
    !(await isSchemaPrefixFor(adapter, rec["table"], resolvedCol1Split.table))
  ) {
    rec["column2"] = resolvedCol1Split.column;
    rec["column1"] = rec["table"];
    rec["table"] = resolvedCol1Split.table;
    return undefined;
  }
  const split =
    resolvedTblSplit ??
    splitDottedTableColumn(rec["table"]) ??
    splitDottedTableColumn(unquoteIdentifier(rec["table"]));
  if (split !== null && !isMainOrTemp(split.table)) {
    const unsplit = rec["table"];
    rec["table"] = split.table;
    rec["column2"] = rec["column1"];
    rec["column1"] = split.column;
    return unsplit;
  }
  if (
    split === null &&
    rec["column1"].includes(".") &&
    !isMainOrTemp(rec["table"])
  ) {
    const splitCol1 =
      splitDottedTableColumn(rec["column1"]) ??
      splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
    if (
      splitCol1 !== null &&
      !(await isSchemaPrefixFor(adapter, rec["table"], splitCol1.table))
    ) {
      rec["column2"] = splitCol1.column;
      rec["column1"] = rec["table"];
      rec["table"] = splitCol1.table;
    }
  }
  return undefined;
}
