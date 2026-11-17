/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_correlation
 *
 * Isolates Code Mode-only positional, container, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_correlation` so
 * Direct MCP calls validate literally.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  CorrelationCodeModeValidationSchema,
  preprocessCorrelationCodeModePreSplit,
} from "../../schemas/stats.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import { parseCorrelationColumnsList } from "../../schemas/stats/percentile-corr-preprocess.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnsExist,
  validateTableExists,
} from "./helpers.js";

const isUnsetCorrStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

/** Prepare Code Mode candidate parameters for `sqlite_stats_correlation`. */
export async function prepareCorrelationCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  rec: Record<string, unknown>;
  unsplitTableCandidate: string | undefined;
}> {
  const pre = preprocessCorrelationCodeModePreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    CorrelationCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid correlation parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec = copySafeOwnStatsProps(pre);
  if (rec["columns"] !== undefined && rec["columns"] !== null) {
    const parsedCols = parseCorrelationColumnsList(rec["columns"]);
    const hasCol1 =
      typeof rec["column1"] === "string" && !isUnsetCorrStr(rec["column1"]);
    const hasCol2 =
      typeof rec["column2"] === "string" && !isUnsetCorrStr(rec["column2"]);
    if (parsedCols !== null && parsedCols.length === 2) {
      if (!hasCol1) rec["column1"] = parsedCols[0];
      if (!hasCol2) rec["column2"] = parsedCols[1];
      Reflect.deleteProperty(rec, "columns");
    } else if (!hasCol1 || !hasCol2) {
      throw new ValidationError(
        "'columns' must contain exactly 2 column names for correlation",
        "VALIDATION_ERROR",
      );
    } else {
      Reflect.deleteProperty(rec, "columns");
    }
  }

  let unsplitTableCandidate: string | undefined;
  if (
    typeof rec["table"] === "string" &&
    isUnsetCorrStr(rec["column1"]) &&
    isUnsetCorrStr(rec["column2"])
  ) {
    const parsedFromTable = parseCorrelationColumnsList(rec["table"]);
    if (parsedFromTable !== null && parsedFromTable.length === 2) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = undefined;
      rec["column1"] = parsedFromTable[0];
      rec["column2"] = parsedFromTable[1];
    }
  }

  const resolveWithHint = async (
    rawRef: string,
  ): Promise<{ table: string; column: string } | null> =>
    (await resolveDottedWithOptionalSchema(adapter, rawRef, rec["schema"])) ??
    splitDottedTableColumn(rawRef) ??
    splitDottedTableColumn(unquoteIdentifier(rawRef));

  const hasTable =
    typeof rec["table"] === "string" && !isUnsetCorrStr(rec["table"]);
  if (!hasTable) {
    if (typeof rec["column1"] === "string" && rec["column1"].includes(".")) {
      const split = await resolveWithHint(rec["column1"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["column1"] = split.column;
      }
    } else if (
      typeof rec["column2"] === "string" &&
      rec["column2"].includes(".")
    ) {
      const split = await resolveWithHint(rec["column2"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["column2"] = split.column;
      }
    }
  } else if (
    typeof rec["table"] === "string" &&
    isUnsetCorrStr(rec["column1"]) &&
    typeof rec["column2"] === "string" &&
    !isUnsetCorrStr(rec["column2"])
  ) {
    const split = await resolveWithHint(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["column1"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    typeof rec["column1"] === "string" &&
    !isUnsetCorrStr(rec["column1"]) &&
    isUnsetCorrStr(rec["column2"])
  ) {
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
    const isMainOrTemp = (s: string): boolean =>
      ["main", "temp"].includes(
        s.replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      );
    const isSchemaPrefixFor = async (
      prefix: string,
      tbl: string,
    ): Promise<boolean> => {
      try {
        await validateTableExists(adapter, `${prefix}.${tbl}`, true);
        return true;
      } catch {
        return false;
      }
    };
    if (
      resolvedCol1Split !== null &&
      !isMainOrTemp(rec["table"]) &&
      !(await isSchemaPrefixFor(rec["table"], resolvedCol1Split.table))
    ) {
      rec["column2"] = resolvedCol1Split.column;
      rec["column1"] = rec["table"];
      rec["table"] = resolvedCol1Split.table;
    } else {
      const split =
        resolvedTblSplit ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null && !isMainOrTemp(split.table)) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["column2"] = rec["column1"];
        rec["column1"] = split.column;
      } else if (
        split === null &&
        rec["column1"].includes(".") &&
        !isMainOrTemp(rec["table"])
      ) {
        const splitCol1 =
          splitDottedTableColumn(rec["column1"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
        if (
          splitCol1 !== null &&
          !(await isSchemaPrefixFor(rec["table"], splitCol1.table))
        ) {
          rec["column2"] = splitCol1.column;
          rec["column1"] = rec["table"];
          rec["table"] = splitCol1.table;
        }
      }
    }
  }

  return { rec, unsplitTableCandidate };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_correlation`. */
export async function recoverCorrelationCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialCol1: string,
  initialCol2: string,
  unsplitTableCandidate: string | undefined,
  tableErr: unknown,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveCol1: string;
  effectiveCol2: string;
}> {
  let effectiveTable = initialTable;
  let effectiveCol1 = initialCol1;
  let effectiveCol2 = initialCol2;

  const tryValidate = async (
    cand: string,
  ): Promise<{ schema: string; table: string } | undefined> => {
    try {
      return await validateTableExists(adapter, cand, true);
    } catch {
      return undefined;
    }
  };
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidate(unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "column2: Invalid input: expected string, received undefined",
    );
  }
  const fmtRef = (s: string): string =>
    s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
      ? quoteSingleIdentifier(unquoteIdentifier(s))
      : s;
  let recovered: { schema: string; table: string } | undefined;
  const recoverDottedCol = async (
    colKey: "column1" | "column2",
  ): Promise<{ table: string; column: string } | null> => {
    const colVal = colKey === "column1" ? effectiveCol1 : effectiveCol2;
    const resSchemaCol = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(colVal)}`,
    );
    if (resSchemaCol !== null) {
      recovered = await tryValidate(resSchemaCol.table);
      if (recovered !== undefined) {
        effectiveTable = resSchemaCol.table;
        if (colKey === "column1") effectiveCol1 = resSchemaCol.column;
        else effectiveCol2 = resSchemaCol.column;
        return null;
      }
    }
    const splitCol =
      (await resolveDottedTableAndColumn(adapter, colVal)) ??
      splitDottedTableColumn(colVal) ??
      splitDottedTableColumn(unquoteIdentifier(colVal));
    if (splitCol !== null) {
      const colTblRef = fmtRef(splitCol.table);
      for (const candidate of [
        `${effectiveTable}.${colTblRef}`,
        `${colTblRef}.${effectiveTable}`,
      ]) {
        recovered = await tryValidate(candidate);
        if (recovered !== undefined) {
          effectiveTable = candidate;
          if (colKey === "column1") effectiveCol1 = splitCol.column;
          else effectiveCol2 = splitCol.column;
          return null;
        }
      }
    }
    return splitCol;
  };
  if (!effectiveTable.includes(".") && effectiveCol1.includes(".")) {
    await recoverDottedCol("column1");
  }
  if (
    !recovered &&
    !effectiveTable.includes(".") &&
    effectiveCol2.includes(".")
  ) {
    const splitCol = await recoverDottedCol("column2");
    if (splitCol !== null) {
      const combinedCol1 = `${effectiveTable}.${effectiveCol1}`;
      try {
        await validateColumnsExist(adapter, splitCol.table, [combinedCol1]);
        recovered = await tryValidate(splitCol.table);
        if (recovered !== undefined) {
          effectiveTable = splitCol.table;
          effectiveCol1 = combinedCol1;
          effectiveCol2 = splitCol.column;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!recovered && effectiveTable.includes(".")) {
    if (!effectiveCol1.includes(".")) {
      const res1 = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveCol1)}.${unquoteIdentifier(effectiveTable)}`,
      );
      if (res1 !== null) {
        recovered = await tryValidate(res1.table);
        if (recovered !== undefined) {
          effectiveTable = res1.table;
          effectiveCol1 = res1.column;
        }
      }
    }
    if (!recovered && !effectiveCol2.includes(".")) {
      const res2 = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveCol2)}.${unquoteIdentifier(effectiveTable)}`,
      );
      if (res2 !== null) {
        recovered = await tryValidate(res2.table);
        if (recovered !== undefined) {
          effectiveTable = res2.table;
          effectiveCol2 = effectiveCol1;
          effectiveCol1 = res2.column;
        }
      }
    }
    const splitTbl =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
    const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
    if (!recovered) {
      const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
      recovered = await tryValidate(swappedTbl);
      if (recovered !== undefined) {
        effectiveTable = swappedTbl;
      }
    }
    if (!recovered && !effectiveCol1.includes(".")) {
      const cand = `${effectiveCol1}.${fmtRef(partA)}`;
      recovered = await tryValidate(cand);
      if (recovered !== undefined) {
        effectiveTable = cand;
        effectiveCol1 = partB;
      }
    }
    if (!recovered && !effectiveCol2.includes(".")) {
      const cand = `${effectiveCol2}.${fmtRef(partA)}`;
      recovered = await tryValidate(cand);
      if (recovered !== undefined) {
        effectiveTable = cand;
        effectiveCol2 = effectiveCol1;
        effectiveCol1 = partB;
      }
    }
    if (!recovered) {
      const resolvedCombined = await resolveDottedTableAndColumn(
        adapter,
        `${effectiveTable}.${effectiveCol1}`,
      );
      if (resolvedCombined !== null) {
        recovered = await tryValidate(resolvedCombined.table);
        if (recovered !== undefined) {
          effectiveTable = resolvedCombined.table;
          effectiveCol1 = resolvedCombined.column;
        }
      }
    }
  }
  if (!recovered) throw tableErr;
  return {
    tableCheck: recovered,
    effectiveTable,
    effectiveCol1,
    effectiveCol2,
  };
}
