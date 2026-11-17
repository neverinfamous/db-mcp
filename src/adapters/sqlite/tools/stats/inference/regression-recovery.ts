/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_regression
 *
 * Isolates Code Mode-only positional, container, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_regression` so
 * Direct MCP calls validate literally.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { parseRegressionColumnsList } from "../../../schemas/stats/outliers-reg-preprocess.js";
import {
  RegressionCodeModePostPreprocessSchema,
  RegressionCodeModeValidationSchema,
  preprocessRegressionCodeModePreSplit,
} from "../../../schemas/stats.js";
import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
} from "../helpers.js";

const isUnsetRegStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

const fmtRef = (s: string): string =>
  s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
    ? quoteSingleIdentifier(unquoteIdentifier(s))
    : s;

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
  if (rec["columns"] !== undefined && rec["columns"] !== null) {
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
    } else if (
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
    } else if (!hasXCol || !hasYCol) {
      throw new ValidationError(
        "'columns' must contain exactly 2 column names for regression",
        "VALIDATION_ERROR",
      );
    } else {
      Reflect.deleteProperty(rec, "columns");
    }
  }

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

  const resolveWithHint = async (
    rawRef: string,
  ): Promise<{ table: string; column: string } | null> =>
    (await resolveDottedWithOptionalSchema(adapter, rawRef, rec["schema"])) ??
    splitDottedTableColumn(rawRef) ??
    splitDottedTableColumn(unquoteIdentifier(rawRef));

  const hasTable =
    typeof rec["table"] === "string" && !isUnsetRegStr(rec["table"]);
  if (!hasTable) {
    if (typeof rec["xColumn"] === "string" && rec["xColumn"].includes(".")) {
      const split = await resolveWithHint(rec["xColumn"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["xColumn"] = split.column;
      }
    } else if (
      typeof rec["yColumn"] === "string" &&
      rec["yColumn"].includes(".")
    ) {
      const split = await resolveWithHint(rec["yColumn"]);
      if (split !== null) {
        rec["table"] = split.table;
        rec["yColumn"] = split.column;
      }
    }
  } else if (
    typeof rec["table"] === "string" &&
    isUnsetRegStr(rec["xColumn"]) &&
    typeof rec["yColumn"] === "string" &&
    !isUnsetRegStr(rec["yColumn"])
  ) {
    const split = await resolveWithHint(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["xColumn"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    typeof rec["xColumn"] === "string" &&
    !isUnsetRegStr(rec["xColumn"]) &&
    isUnsetRegStr(rec["yColumn"])
  ) {
    const resolvedTblSplit = await resolveDottedWithOptionalSchema(
      adapter,
      rec["table"],
      rec["schema"],
    );
    const resolvedXSplit =
      resolvedTblSplit === null && rec["xColumn"].includes(".")
        ? await resolveDottedWithOptionalSchema(
            adapter,
            rec["xColumn"],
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
      resolvedXSplit !== null &&
      !isMainOrTemp(rec["table"]) &&
      !(await isSchemaPrefixFor(rec["table"], resolvedXSplit.table))
    ) {
      rec["yColumn"] = resolvedXSplit.column;
      rec["xColumn"] = rec["table"];
      rec["table"] = resolvedXSplit.table;
    } else {
      const split =
        resolvedTblSplit ??
        splitDottedTableColumn(rec["table"]) ??
        splitDottedTableColumn(unquoteIdentifier(rec["table"]));
      if (split !== null && !isMainOrTemp(split.table)) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["yColumn"] = rec["xColumn"];
        rec["xColumn"] = split.column;
      } else if (
        split === null &&
        rec["xColumn"].includes(".") &&
        !isMainOrTemp(rec["table"])
      ) {
        const splitX =
          splitDottedTableColumn(rec["xColumn"]) ??
          splitDottedTableColumn(unquoteIdentifier(rec["xColumn"]));
        if (
          splitX !== null &&
          !(await isSchemaPrefixFor(rec["table"], splitX.table))
        ) {
          rec["yColumn"] = splitX.column;
          rec["xColumn"] = rec["table"];
          rec["table"] = splitX.table;
        }
      }
    }
  }

  return { rec, unsplitTableCandidate };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_regression`. */
export async function recoverRegressionCodeModeTableTarget(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  initialTable: string,
  initialXCol: string,
  initialYCol: string,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveXCol: string;
  effectiveYCol: string;
}> {
  let effectiveTable = initialTable;
  let effectiveXCol = initialXCol;
  let effectiveYCol = initialYCol;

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
      "yColumn: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }
  let recovered: { schema: string; table: string } | undefined;
  const recoverDottedCol = async (
    colKey: "xColumn" | "yColumn",
  ): Promise<{ table: string; column: string } | null> => {
    const colVal = colKey === "xColumn" ? effectiveXCol : effectiveYCol;
    const resSchemaCol = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(colVal)}`,
    );
    if (resSchemaCol !== null) {
      recovered = await tryValidate(resSchemaCol.table);
      if (recovered !== undefined) {
        effectiveTable = resSchemaCol.table;
        if (colKey === "xColumn") effectiveXCol = resSchemaCol.column;
        else effectiveYCol = resSchemaCol.column;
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
          if (colKey === "xColumn") effectiveXCol = splitCol.column;
          else effectiveYCol = splitCol.column;
          return null;
        }
      }
    }
    return splitCol;
  };

  if (!effectiveTable.includes(".") && effectiveXCol.includes(".")) {
    await recoverDottedCol("xColumn");
  }
  if (
    !recovered &&
    !effectiveTable.includes(".") &&
    effectiveYCol.includes(".")
  ) {
    const splitCol = await recoverDottedCol("yColumn");
    if (splitCol !== null) {
      const combinedXCol = `${effectiveTable}.${effectiveXCol}`;
      try {
        await validateColumnsExist(adapter, splitCol.table, [combinedXCol]);
        recovered = await tryValidate(splitCol.table);
        if (recovered !== undefined) {
          effectiveTable = splitCol.table;
          effectiveXCol = combinedXCol;
          effectiveYCol = splitCol.column;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!recovered && effectiveTable.includes(".")) {
    if (!effectiveXCol.includes(".")) {
      const res1 = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveXCol)}.${unquoteIdentifier(effectiveTable)}`,
      );
      if (res1 !== null) {
        recovered = await tryValidate(res1.table);
        if (recovered !== undefined) {
          effectiveTable = res1.table;
          effectiveXCol = res1.column;
        }
      }
    }
    if (!recovered && !effectiveYCol.includes(".")) {
      const res2 = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveYCol)}.${unquoteIdentifier(effectiveTable)}`,
      );
      if (res2 !== null) {
        recovered = await tryValidate(res2.table);
        if (recovered !== undefined) {
          effectiveTable = res2.table;
          effectiveYCol = effectiveXCol;
          effectiveXCol = res2.column;
        }
      }
    }
    const splitSwapped =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA = splitSwapped?.table ?? effectiveTable.slice(0, dotIdx);
    const partB = splitSwapped?.column ?? effectiveTable.slice(dotIdx + 1);
    if (!recovered) {
      const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
      recovered = await tryValidate(swappedTbl);
      if (recovered !== undefined) effectiveTable = swappedTbl;
    }
    if (!recovered && !effectiveXCol.includes(".")) {
      const cand = `${effectiveXCol}.${fmtRef(partA)}`;
      recovered = await tryValidate(cand);
      if (recovered !== undefined) {
        effectiveTable = cand;
        effectiveXCol = partB;
      }
    }
    if (!recovered && !effectiveYCol.includes(".")) {
      const cand = `${effectiveYCol}.${fmtRef(partA)}`;
      recovered = await tryValidate(cand);
      if (recovered !== undefined) {
        effectiveTable = cand;
        effectiveYCol = effectiveXCol;
        effectiveXCol = partB;
      }
    }
    if (!recovered) {
      const parsedTbl = parseTableReference(effectiveTable);
      const combinedCandidates = [
        `${effectiveTable}.${effectiveXCol}`,
        ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
          ? [
              `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(effectiveXCol)}`,
            ]
          : []),
      ];
      for (const cand of combinedCandidates) {
        const resolvedCombined = await resolveDottedTableAndColumn(
          adapter,
          cand,
        );
        if (resolvedCombined !== null) {
          try {
            const candCheck = await validateTableExists(
              adapter,
              resolvedCombined.table,
              true,
            );
            await validateColumnExists(
              adapter,
              resolvedCombined.table,
              resolvedCombined.column,
            );
            recovered = candCheck;
            effectiveTable = resolvedCombined.table;
            effectiveXCol = resolvedCombined.column;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
    if (!recovered && rec["degree"] === undefined) {
      const partAExists = (await tryValidate(partA)) !== undefined;
      if (partAExists) {
        RegressionCodeModePostPreprocessSchema.parse({
          ...rec,
          table: partA,
          xColumn: partB,
          yColumn: effectiveXCol,
          degree: effectiveYCol,
        });
      }
    }
  }

  if (!recovered) throw err;
  return {
    tableCheck: recovered,
    effectiveTable,
    effectiveXCol,
    effectiveYCol,
  };
}
