/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_outliers
 *
 * Isolates Code Mode-only positional, container, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_outliers` so Direct MCP
 * calls validate literally.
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
import {
  OutlierCodeModePostPreprocessSchema,
  OutlierCodeModeValidationSchema,
  preprocessOutlierCodeModePreSplit,
} from "../../../schemas/stats.js";
import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateTableExists,
} from "../helpers.js";

const isUnsetOutlierStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

const fmtRef = (s: string): string => {
  const u = unquoteIdentifier(s.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
};

/** Prepare Code Mode candidate parameters for `sqlite_stats_outliers`. */
export async function prepareOutlierCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  rec: Record<string, unknown>;
  unsplitTableCandidate: string | undefined;
  hasExplicitLimit: boolean;
  hasExplicitMaxOutliers: boolean;
}> {
  if (hasDeepDirtyStatsValue(params, true)) {
    OutlierCodeModeValidationSchema.parse(INVALID_STATS_INPUT);
    throw new ValidationError("Invalid outlier parameters", "VALIDATION_ERROR");
  }
  const pre = preprocessOutlierCodeModePreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    OutlierCodeModeValidationSchema.parse(params);
    throw new ValidationError("Invalid outlier parameters", "VALIDATION_ERROR");
  }

  let rec = copySafeOwnStatsProps(pre);
  const hasExplicitLimit =
    rec["limit"] !== undefined &&
    rec["limit"] !== null &&
    !(typeof rec["limit"] === "string" && rec["limit"].trim() === "");
  const hasExplicitMaxOutliers =
    rec["maxOutliers"] !== undefined &&
    rec["maxOutliers"] !== null &&
    !(
      typeof rec["maxOutliers"] === "string" &&
      rec["maxOutliers"].trim() === ""
    );

  let unsplitTableCandidate: string | undefined;
  if (typeof rec["table"] === "string" && isUnsetOutlierStr(rec["column"])) {
    const split =
      (await resolveDottedWithOptionalSchema(
        adapter,
        rec["table"],
        rec["schema"],
      )) ??
      splitDottedTableColumn(rec["table"]) ??
      splitDottedTableColumn(unquoteIdentifier(rec["table"]));
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["column"] === "string" &&
    isUnsetOutlierStr(rec["table"])
  ) {
    const split =
      (await resolveDottedWithOptionalSchema(
        adapter,
        rec["column"],
        rec["schema"],
      )) ??
      splitDottedTableColumn(rec["column"]) ??
      splitDottedTableColumn(unquoteIdentifier(rec["column"]));
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  }

  if (
    rec["schema"] === undefined &&
    typeof rec["table"] === "string" &&
    typeof rec["column"] === "string" &&
    typeof rec["method"] === "string" &&
    ![
      "iqr",
      "zscore",
      "z-score",
      "z_score",
      "interquartile",
      "interquartile_range",
      "",
    ].includes(
      rec["method"]
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase(),
    )
  ) {
    const rawTbl = rec["table"];
    const rawCol = rec["column"];
    const rawMethod = rec["method"];
    const combinedTbl = `${fmtRef(rawTbl)}.${fmtRef(rawCol)}`;
    const swappedTbl = `${fmtRef(rawCol)}.${fmtRef(rawTbl)}`;
    let validAsIs = false;
    try {
      await validateTableExists(adapter, rawTbl, true);
      await validateColumnExists(adapter, rawTbl, rawCol);
      validAsIs = true;
    } catch {
      /* ignore */
    }
    if (!validAsIs) {
      for (const candTbl of [combinedTbl, swappedTbl]) {
        try {
          await validateTableExists(adapter, candTbl, true);
          await validateColumnExists(adapter, candTbl, rawMethod);
          const nextRec = copySafeOwnStatsProps(rec);
          nextRec["table"] = candTbl;
          nextRec["column"] = rawMethod;
          Reflect.deleteProperty(nextRec, "method");
          rec = nextRec;
          break;
        } catch {
          // try next candidate
        }
      }
    }
  }

  return {
    rec,
    unsplitTableCandidate,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_outliers`. */
export async function recoverOutlierCodeModeTableTarget(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  initialTable: string,
  initialColumn: string,
  unsplitTableCandidate: string | undefined,
  tableErr: unknown,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  let effectiveTable = initialTable;
  let effectiveColumn = initialColumn;

  if (unsplitTableCandidate !== undefined) {
    let unsplitExists = false;
    try {
      await validateTableExists(adapter, unsplitTableCandidate, true);
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        "column: Invalid input: expected string, received undefined",
        "VALIDATION_ERROR",
      );
    }
  }

  let recovered: { schema: string; table: string } | undefined;
  if (!effectiveTable.includes(".") && effectiveColumn.includes(".")) {
    const splitCol =
      (await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
      )) ??
      (await resolveDottedTableAndColumn(adapter, effectiveColumn)) ??
      splitDottedTableColumn(effectiveColumn) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
    if (splitCol !== null) {
      for (const cand of [
        splitCol.table,
        `${effectiveTable}.${splitCol.table}`,
        `${splitCol.table}.${effectiveTable}`,
      ]) {
        try {
          recovered = await validateTableExists(adapter, cand, true);
          effectiveTable = cand;
          effectiveColumn = splitCol.column;
          break;
        } catch {
          // ignore
        }
      }
    }
  }

  if (!recovered && effectiveTable.includes(".")) {
    const splitSwapped =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA =
      splitSwapped !== null ? splitSwapped.table : effectiveTable.slice(0, dotIdx);
    const partB =
      splitSwapped !== null
        ? splitSwapped.column
        : effectiveTable.slice(dotIdx + 1);
    const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
    try {
      recovered = await validateTableExists(adapter, swappedTbl, true);
      effectiveTable = swappedTbl;
    } catch {
      if (!effectiveColumn.includes(".")) {
        const colPrefixedTbl = `${fmtRef(effectiveColumn)}.${fmtRef(partA)}`;
        try {
          recovered = await validateTableExists(adapter, colPrefixedTbl, true);
          effectiveTable = colPrefixedTbl;
          effectiveColumn = partB;
        } catch {
          // ignore
        }
      }
      if (!recovered) {
        const parsedTbl = parseTableReference(effectiveTable);
        const combinedCandidates = [
          ...(!effectiveColumn.includes(".")
            ? [
                `${unquoteIdentifier(effectiveColumn)}.${unquoteIdentifier(effectiveTable)}`,
              ]
            : []),
          `${effectiveTable}.${effectiveColumn}`,
          ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
            ? [
                `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(effectiveColumn)}`,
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
              effectiveColumn = resolvedCombined.column;
              break;
            } catch {
              // ignore
            }
          }
        }
      }
    }
    if (!recovered && rec["method"] === undefined) {
      let partAExists = false;
      try {
        await validateTableExists(adapter, partA, true);
        partAExists = true;
      } catch {
        // ignore
      }
      if (partAExists) {
        OutlierCodeModePostPreprocessSchema.parse({
          ...rec,
          table: partA,
          column: partB,
          method: effectiveColumn,
        });
      }
    }
  }

  if (!recovered) throw tableErr;
  return { effectiveTable, effectiveColumn, tableCheck: recovered };
}
