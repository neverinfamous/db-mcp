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
import { RegressionCodeModePostPreprocessSchema } from "../../../schemas/stats.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
} from "../helpers.js";

export { prepareRegressionCodeModeCandidate } from "./regression-candidate.js";

const fmtRef = (s: string): string =>
  s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
    ? quoteSingleIdentifier(unquoteIdentifier(s))
    : s;

interface RegressionRecoveryState {
  tableCheck: { schema: string; table: string } | undefined;
  effectiveTable: string;
  effectiveXCol: string;
  effectiveYCol: string;
}

async function tryValidateTable(
  adapter: SqliteAdapter,
  cand: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, cand, true);
  } catch {
    return undefined;
  }
}

async function stepValidateCandidates(
  adapter: SqliteAdapter,
  candidates: readonly string[],
  index: number,
): Promise<{
  candidate: string;
  check: { schema: string; table: string };
} | null> {
  const candidate = candidates[index];
  if (candidate === undefined) return null;
  const check = await tryValidateTable(adapter, candidate);
  if (check !== undefined) return { candidate, check };
  return stepValidateCandidates(adapter, candidates, index + 1);
}

async function recoverDottedColumnTarget(
  adapter: SqliteAdapter,
  state: RegressionRecoveryState,
  colKey: "xColumn" | "yColumn",
): Promise<{ table: string; column: string } | null> {
  const colVal =
    colKey === "xColumn" ? state.effectiveXCol : state.effectiveYCol;
  const resSchemaCol = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(state.effectiveTable)}.${unquoteIdentifier(colVal)}`,
  );
  if (resSchemaCol !== null) {
    const check = await tryValidateTable(adapter, resSchemaCol.table);
    if (check !== undefined) {
      state.tableCheck = check;
      state.effectiveTable = resSchemaCol.table;
      if (colKey === "xColumn") state.effectiveXCol = resSchemaCol.column;
      else state.effectiveYCol = resSchemaCol.column;
      return null;
    }
  }
  const splitCol =
    (await resolveDottedTableAndColumn(adapter, colVal)) ??
    splitDottedTableColumn(colVal) ??
    splitDottedTableColumn(unquoteIdentifier(colVal));
  if (splitCol === null) return null;

  const colTblRef = fmtRef(splitCol.table);
  const found = await stepValidateCandidates(
    adapter,
    [`${state.effectiveTable}.${colTblRef}`, `${colTblRef}.${state.effectiveTable}`],
    0,
  );
  if (found !== null) {
    state.tableCheck = found.check;
    state.effectiveTable = found.candidate;
    if (colKey === "xColumn") state.effectiveXCol = splitCol.column;
    else state.effectiveYCol = splitCol.column;
    return null;
  }
  return splitCol;
}

async function tryRecoverCombinedDottedCandidates(
  adapter: SqliteAdapter,
  state: RegressionRecoveryState,
  candidates: readonly string[],
  index: number,
): Promise<boolean> {
  const cand = candidates[index];
  if (cand === undefined) return false;
  const resolvedCombined = await resolveDottedTableAndColumn(adapter, cand);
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
      state.tableCheck = candCheck;
      state.effectiveTable = resolvedCombined.table;
      state.effectiveXCol = resolvedCombined.column;
      return true;
    } catch {
      // ignore
    }
  }
  return tryRecoverCombinedDottedCandidates(
    adapter,
    state,
    candidates,
    index + 1,
  );
}

async function trySwapTablePartsAndCols(
  adapter: SqliteAdapter,
  state: RegressionRecoveryState,
  partA: string,
  partB: string,
): Promise<void> {
  if (!state.effectiveXCol.includes(".")) {
    const res1 = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(state.effectiveXCol)}.${unquoteIdentifier(state.effectiveTable)}`,
    );
    if (res1 !== null) {
      const check = await tryValidateTable(adapter, res1.table);
      if (check !== undefined) {
        state.tableCheck = check;
        state.effectiveTable = res1.table;
        state.effectiveXCol = res1.column;
        return;
      }
    }
  }
  if (!state.effectiveYCol.includes(".")) {
    const res2 = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(state.effectiveYCol)}.${unquoteIdentifier(state.effectiveTable)}`,
    );
    if (res2 !== null) {
      const check = await tryValidateTable(adapter, res2.table);
      if (check !== undefined) {
        state.tableCheck = check;
        state.effectiveTable = res2.table;
        state.effectiveYCol = state.effectiveXCol;
        state.effectiveXCol = res2.column;
        return;
      }
    }
  }
  const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
  const swappedCheck = await tryValidateTable(adapter, swappedTbl);
  if (swappedCheck !== undefined) {
    state.tableCheck = swappedCheck;
    state.effectiveTable = swappedTbl;
    return;
  }
  if (!state.effectiveXCol.includes(".")) {
    const cand = `${state.effectiveXCol}.${fmtRef(partA)}`;
    const check = await tryValidateTable(adapter, cand);
    if (check !== undefined) {
      state.tableCheck = check;
      state.effectiveTable = cand;
      state.effectiveXCol = partB;
      return;
    }
  }
  if (!state.effectiveYCol.includes(".")) {
    const cand = `${state.effectiveYCol}.${fmtRef(partA)}`;
    const check = await tryValidateTable(adapter, cand);
    if (check !== undefined) {
      state.tableCheck = check;
      state.effectiveTable = cand;
      state.effectiveYCol = state.effectiveXCol;
      state.effectiveXCol = partB;
    }
  }
}

async function recoverFromDottedTableRef(
  adapter: SqliteAdapter,
  rec: Record<string, unknown>,
  state: RegressionRecoveryState,
): Promise<void> {
  const splitSwapped =
    splitDottedTableColumn(state.effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(state.effectiveTable));
  const dotIdx = state.effectiveTable.indexOf(".");
  const partA = splitSwapped?.table ?? state.effectiveTable.slice(0, dotIdx);
  const partB = splitSwapped?.column ?? state.effectiveTable.slice(dotIdx + 1);

  await trySwapTablePartsAndCols(adapter, state, partA, partB);

  if (!state.tableCheck) {
    const parsedTbl = parseTableReference(state.effectiveTable);
    const combinedCandidates = [
      `${state.effectiveTable}.${state.effectiveXCol}`,
      ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
        ? [
            `${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(state.effectiveXCol)}`,
          ]
        : []),
    ];
    await tryRecoverCombinedDottedCandidates(
      adapter,
      state,
      combinedCandidates,
      0,
    );
  }
  if (!state.tableCheck && rec["degree"] === undefined) {
    const partAExists = (await tryValidateTable(adapter, partA)) !== undefined;
    if (partAExists) {
      RegressionCodeModePostPreprocessSchema.parse({
        ...rec,
        table: partA,
        xColumn: partB,
        yColumn: state.effectiveXCol,
        degree: state.effectiveYCol,
      });
    }
  }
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
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "yColumn: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }

  const state: RegressionRecoveryState = {
    tableCheck: undefined,
    effectiveTable: initialTable,
    effectiveXCol: initialXCol,
    effectiveYCol: initialYCol,
  };

  if (!state.effectiveTable.includes(".") && state.effectiveXCol.includes(".")) {
    await recoverDottedColumnTarget(adapter, state, "xColumn");
  }
  if (
    !state.tableCheck &&
    !state.effectiveTable.includes(".") &&
    state.effectiveYCol.includes(".")
  ) {
    const splitCol = await recoverDottedColumnTarget(adapter, state, "yColumn");
    if (splitCol !== null) {
      const combinedXCol = `${state.effectiveTable}.${state.effectiveXCol}`;
      try {
        await validateColumnsExist(adapter, splitCol.table, [combinedXCol]);
        const check = await tryValidateTable(adapter, splitCol.table);
        if (check !== undefined) {
          state.tableCheck = check;
          state.effectiveTable = splitCol.table;
          state.effectiveXCol = combinedXCol;
          state.effectiveYCol = splitCol.column;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!state.tableCheck && state.effectiveTable.includes(".")) {
    await recoverFromDottedTableRef(adapter, rec, state);
  }

  if (!state.tableCheck) throw err;
  return {
    tableCheck: state.tableCheck,
    effectiveTable: state.effectiveTable,
    effectiveXCol: state.effectiveXCol,
    effectiveYCol: state.effectiveYCol,
  };
}
