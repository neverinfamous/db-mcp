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
import { findFirstSequential } from "../async-helpers.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateTableExists,
} from "../helpers.js";

interface RecoveredOutlierTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}

const KNOWN_OUTLIER_METHODS = new Set([
  "iqr",
  "zscore",
  "z-score",
  "z_score",
  "interquartile",
  "interquartile_range",
  "",
]);

const isUnsetOutlierStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

const fmtRef = (s: string): string => {
  const u = unquoteIdentifier(s.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u) ? u : quoteSingleIdentifier(u);
};

async function tryValidateOutlierTableAndCol(
  adapter: SqliteAdapter,
  table: string,
  column: string,
): Promise<boolean> {
  try {
    await validateTableExists(adapter, table, true);
    await validateColumnExists(adapter, table, column);
    return true;
  } catch {
    return false;
  }
}

async function splitDottedOutlierFields(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<string | undefined> {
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
      const unsplit = rec["table"];
      rec["table"] = split.table;
      rec["column"] = split.column;
      return unsplit;
    }
    return undefined;
  }
  if (typeof rec["column"] === "string" && isUnsetOutlierStr(rec["table"])) {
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
  return undefined;
}

async function tryRecoverUnknownMethodArg(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (
    rec["schema"] !== undefined ||
    typeof rec["table"] !== "string" ||
    typeof rec["column"] !== "string" ||
    typeof rec["method"] !== "string"
  ) {
    return rec;
  }
  const normalizedMethod = rec["method"]
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase();
  if (KNOWN_OUTLIER_METHODS.has(normalizedMethod)) {
    return rec;
  }

  const rawTbl = rec["table"];
  const rawCol = rec["column"];
  const rawMethod = rec["method"];
  if (await tryValidateOutlierTableAndCol(adapter, rawTbl, rawCol)) {
    return rec;
  }

  const combinedTbl = `${fmtRef(rawTbl)}.${fmtRef(rawCol)}`;
  const swappedTbl = `${fmtRef(rawCol)}.${fmtRef(rawTbl)}`;
  const matchedTbl = await findFirstSequential(
    [combinedTbl, swappedTbl],
    async (candTbl) =>
      (await tryValidateOutlierTableAndCol(adapter, candTbl, rawMethod))
        ? candTbl
        : undefined,
  );
  if (matchedTbl === undefined) {
    return rec;
  }

  const nextRec = copySafeOwnStatsProps(rec);
  nextRec["table"] = matchedTbl;
  nextRec["column"] = rawMethod;
  Reflect.deleteProperty(nextRec, "method");
  return nextRec;
}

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

  const unsplitTableCandidate = await splitDottedOutlierFields(adapter, rec);
  rec = await tryRecoverUnknownMethodArg(adapter, rec);

  return {
    rec,
    unsplitTableCandidate,
    hasExplicitLimit,
    hasExplicitMaxOutliers,
  };
}

async function assertUnsplitOutlierTableMissing(
  adapter: SqliteAdapter,
  unsplitTableCandidate: string | undefined,
): Promise<void> {
  if (unsplitTableCandidate === undefined) {
    return;
  }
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

async function tryRecoverOutlierFromDottedCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<RecoveredOutlierTarget | undefined> {
  const splitCol =
    (await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
    )) ??
    (await resolveDottedTableAndColumn(adapter, effectiveColumn)) ??
    splitDottedTableColumn(effectiveColumn) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
  if (splitCol === null) {
    return undefined;
  }
  return findFirstSequential(
    [
      splitCol.table,
      `${effectiveTable}.${splitCol.table}`,
      `${splitCol.table}.${effectiveTable}`,
    ],
    async (cand) => {
      try {
        const tableCheck = await validateTableExists(adapter, cand, true);
        return {
          effectiveTable: cand,
          effectiveColumn: splitCol.column,
          tableCheck,
        };
      } catch {
        return undefined;
      }
    },
  );
}

async function tryProbeCombinedOutlierCandidate(
  adapter: SqliteAdapter,
  cand: string,
): Promise<RecoveredOutlierTarget | undefined> {
  const resolvedCombined = await resolveDottedTableAndColumn(adapter, cand);
  if (resolvedCombined === null) {
    return undefined;
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      resolvedCombined.table,
      true,
    );
    await validateColumnExists(
      adapter,
      resolvedCombined.table,
      resolvedCombined.column,
    );
    return {
      effectiveTable: resolvedCombined.table,
      effectiveColumn: resolvedCombined.column,
      tableCheck,
    };
  } catch {
    return undefined;
  }
}

async function tryRecoverOutlierFromDottedTable(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<RecoveredOutlierTarget | undefined> {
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
    const tableCheck = await validateTableExists(adapter, swappedTbl, true);
    return { effectiveTable: swappedTbl, effectiveColumn, tableCheck };
  } catch {
    // try other candidates
  }

  if (!effectiveColumn.includes(".")) {
    const colPrefixedTbl = `${fmtRef(effectiveColumn)}.${fmtRef(partA)}`;
    try {
      const tableCheck = await validateTableExists(adapter, colPrefixedTbl, true);
      return {
        effectiveTable: colPrefixedTbl,
        effectiveColumn: partB,
        tableCheck,
      };
    } catch {
      // ignore
    }
  }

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
  const combinedMatch = await findFirstSequential(
    combinedCandidates,
    (cand) => tryProbeCombinedOutlierCandidate(adapter, cand),
  );
  if (combinedMatch !== undefined) {
    return combinedMatch;
  }

  if (rec["method"] === undefined) {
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
  return undefined;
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
  await assertUnsplitOutlierTableMissing(adapter, unsplitTableCandidate);

  if (!initialTable.includes(".") && initialColumn.includes(".")) {
    const colRecovered = await tryRecoverOutlierFromDottedCol(
      adapter,
      initialTable,
      initialColumn,
    );
    if (colRecovered !== undefined) {
      return colRecovered;
    }
  }

  if (initialTable.includes(".")) {
    const tblRecovered = await tryRecoverOutlierFromDottedTable(
      adapter,
      rec,
      initialTable,
      initialColumn,
    );
    if (tblRecovered !== undefined) {
      return tblRecovered;
    }
  }

  throw tableErr;
}
