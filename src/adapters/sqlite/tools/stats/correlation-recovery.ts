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
import { findFirstSequential } from "./async-helpers.js";
import {
  applyCorrelationColumnsList,
  isUnsetCorrStr,
  splitCorrelationMissingTableOrCol1,
  splitCorrelationWithCol1Only,
} from "./correlation-recovery-helpers.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnsExist,
  validateTableExists,
} from "./helpers.js";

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
  applyCorrelationColumnsList(rec);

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

  const missingUnsplit = await splitCorrelationMissingTableOrCol1(adapter, rec);
  unsplitTableCandidate ??= missingUnsplit;
  const col1OnlyUnsplit = await splitCorrelationWithCol1Only(adapter, rec);
  unsplitTableCandidate ??= col1OnlyUnsplit;

  return { rec, unsplitTableCandidate };
}

interface CorrelationRecoveredTarget {
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveCol1: string;
  effectiveCol2: string;
}

const fmtCorrRef = (s: string): string =>
  s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
    ? quoteSingleIdentifier(unquoteIdentifier(s))
    : s;

async function tryValidateCorrTable(
  adapter: SqliteAdapter,
  cand: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, cand, true);
  } catch {
    return undefined;
  }
}

async function recoverCorrelationFromDottedCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  colVal: string,
): Promise<{
  tableCheck?: { schema: string; table: string };
  table?: string;
  column?: string;
  splitCol: { table: string; column: string } | null;
}> {
  const resSchemaCol = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(colVal)}`,
  );
  if (resSchemaCol !== null) {
    const tableCheck = await tryValidateCorrTable(adapter, resSchemaCol.table);
    if (tableCheck !== undefined) {
      return {
        tableCheck,
        table: resSchemaCol.table,
        column: resSchemaCol.column,
        splitCol: null,
      };
    }
  }
  const splitCol =
    (await resolveDottedTableAndColumn(adapter, colVal)) ??
    splitDottedTableColumn(colVal) ??
    splitDottedTableColumn(unquoteIdentifier(colVal));
  if (splitCol !== null) {
    const colTblRef = fmtCorrRef(splitCol.table);
    const matched = await findFirstSequential(
      [`${effectiveTable}.${colTblRef}`, `${colTblRef}.${effectiveTable}`],
      async (candidate) => {
        const tableCheck = await tryValidateCorrTable(adapter, candidate);
        return tableCheck !== undefined ? { tableCheck, candidate } : undefined;
      },
    );
    if (matched !== undefined) {
      return {
        tableCheck: matched.tableCheck,
        table: matched.candidate,
        column: splitCol.column,
        splitCol: null,
      };
    }
  }
  return { splitCol };
}

async function recoverCorrelationUnqualifiedTable(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveCol1: string,
  effectiveCol2: string,
): Promise<CorrelationRecoveredTarget | undefined> {
  if (effectiveCol1.includes(".")) {
    const res1 = await recoverCorrelationFromDottedCol(
      adapter,
      effectiveTable,
      effectiveCol1,
    );
    if (
      res1.tableCheck !== undefined &&
      res1.table !== undefined &&
      res1.column !== undefined
    ) {
      return {
        tableCheck: res1.tableCheck,
        effectiveTable: res1.table,
        effectiveCol1: res1.column,
        effectiveCol2,
      };
    }
  }
  if (!effectiveCol2.includes(".")) return undefined;
  const res2 = await recoverCorrelationFromDottedCol(
    adapter,
    effectiveTable,
    effectiveCol2,
  );
  if (
    res2.tableCheck !== undefined &&
    res2.table !== undefined &&
    res2.column !== undefined
  ) {
    return {
      tableCheck: res2.tableCheck,
      effectiveTable: res2.table,
      effectiveCol1,
      effectiveCol2: res2.column,
    };
  }
  if (res2.splitCol !== null) {
    const combinedCol1 = `${effectiveTable}.${effectiveCol1}`;
    try {
      await validateColumnsExist(adapter, res2.splitCol.table, [combinedCol1]);
      const tableCheck = await tryValidateCorrTable(adapter, res2.splitCol.table);
      if (tableCheck !== undefined) {
        return {
          tableCheck,
          effectiveTable: res2.splitCol.table,
          effectiveCol1: combinedCol1,
          effectiveCol2: res2.splitCol.column,
        };
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

async function trySwappedCorrColRef(
  adapter: SqliteAdapter,
  colArg: string,
  effectiveTable: string,
  otherCol: string,
): Promise<CorrelationRecoveredTarget | undefined> {
  if (colArg.includes(".")) return undefined;
  const res = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(colArg)}.${unquoteIdentifier(effectiveTable)}`,
  );
  if (res === null) return undefined;
  const tableCheck = await tryValidateCorrTable(adapter, res.table);
  if (tableCheck === undefined) return undefined;
  return {
    tableCheck,
    effectiveTable: res.table,
    effectiveCol1: res.column,
    effectiveCol2: otherCol,
  };
}

async function recoverCorrelationDottedTable(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveCol1: string,
  effectiveCol2: string,
): Promise<CorrelationRecoveredTarget | undefined> {
  const m1 = await trySwappedCorrColRef(
    adapter,
    effectiveCol1,
    effectiveTable,
    effectiveCol2,
  );
  if (m1 !== undefined) return m1;
  const m2 = await trySwappedCorrColRef(
    adapter,
    effectiveCol2,
    effectiveTable,
    effectiveCol1,
  );
  if (m2 !== undefined) return m2;

  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
  const candidates: { table: string; col1: string; col2: string }[] = [
    { table: `${fmtCorrRef(partB)}.${fmtCorrRef(partA)}`, col1: effectiveCol1, col2: effectiveCol2 },
    ...(!effectiveCol1.includes(".")
      ? [{ table: `${effectiveCol1}.${fmtCorrRef(partA)}`, col1: partB, col2: effectiveCol2 }]
      : []),
    ...(!effectiveCol2.includes(".")
      ? [{ table: `${effectiveCol2}.${fmtCorrRef(partA)}`, col1: partB, col2: effectiveCol1 }]
      : []),
  ];
  const matchedCand = await findFirstSequential(candidates, async (c) => {
    const check = await tryValidateCorrTable(adapter, c.table);
    return check !== undefined
      ? { tableCheck: check, effectiveTable: c.table, effectiveCol1: c.col1, effectiveCol2: c.col2 }
      : undefined;
  });
  if (matchedCand !== undefined) return matchedCand;

  const resolvedCombined = await resolveDottedTableAndColumn(
    adapter,
    `${effectiveTable}.${effectiveCol1}`,
  );
  if (resolvedCombined === null) return undefined;
  const check = await tryValidateCorrTable(adapter, resolvedCombined.table);
  if (check === undefined) return undefined;
  return {
    tableCheck: check,
    effectiveTable: resolvedCombined.table,
    effectiveCol1: resolvedCombined.column,
    effectiveCol2,
  };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_correlation`. */
export async function recoverCorrelationCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialCol1: string,
  initialCol2: string,
  unsplitTableCandidate: string | undefined,
  tableErr: unknown,
): Promise<CorrelationRecoveredTarget> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateCorrTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "column2: Invalid input: expected string, received undefined",
    );
  }
  const recovered = !initialTable.includes(".")
    ? await recoverCorrelationUnqualifiedTable(
        adapter,
        initialTable,
        initialCol1,
        initialCol2,
      )
    : await recoverCorrelationDottedTable(
        adapter,
        initialTable,
        initialCol1,
        initialCol2,
      );
  if (recovered === undefined) throw tableErr;
  return recovered;
}
