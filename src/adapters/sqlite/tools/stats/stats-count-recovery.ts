/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_count
 *
 * Isolates Code Mode-only positional, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_count` so Direct MCP
 * calls validate literally.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  StatsCountCodeModeValidationSchema,
  preprocessStatsCountInput,
} from "../../schemas/stats.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  extractRawCodeModeTargetRefs,
  isUnsetCodeModeStr,
} from "./basic-count-recovery.js";
import { findFirstSequential } from "./async-helpers.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";

/** Prepare Code Mode candidate parameters for `sqlite_stats_count`. */
export async function prepareStatsCountCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (hasDeepDirtyStatsValue(params, true)) {
    return INVALID_STATS_INPUT;
  }
  const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsCount");
  if (!isRecord(unwrappedRaw)) return params;

  const { rawTable, rawCol, rawSchema } =
    extractRawCodeModeTargetRefs(unwrappedRaw);
  if (
    typeof rawCol === "string" &&
    isUnsetCodeModeStr(rawTable) &&
    rawCol.includes(".")
  ) {
    const split = await resolveDottedWithOptionalSchema(
      adapter,
      rawCol,
      rawSchema,
    );
    if (split !== null) {
      const pre = preprocessStatsCountInput(params);
      if (isRecord(pre)) {
        return { ...pre, table: split.table, column: split.column };
      }
    }
  }
  return params;
}

interface CountRecoveredTarget {
  effectiveTable: string;
  normalizedInputCol: string | undefined;
  tableCheck: { schema: string; table: string };
}

async function tryValidateCountTarget(
  adapter: SqliteAdapter,
  table: string,
  column: string | undefined,
): Promise<CountRecoveredTarget | undefined> {
  try {
    const tableCheck = await validateTableExists(adapter, table, true);
    if (column !== undefined && column !== "*" && column !== "1") {
      await validateColumnExists(adapter, table, column);
    }
    return { effectiveTable: table, normalizedInputCol: column, tableCheck };
  } catch {
    return undefined;
  }
}

async function recoverCountUnqualifiedWithCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  initialColVal: string,
): Promise<CountRecoveredTarget | undefined> {
  const directCandidate = await findFirstSequential(
    [
      `${effectiveTable}.${initialColVal}`,
      `${initialColVal}.${effectiveTable}`,
    ],
    (cand) => tryValidateCountTarget(adapter, cand, undefined),
  );
  if (directCandidate !== undefined) return directCandidate;
  if (!initialColVal.includes(".")) return undefined;

  const resolvedSchemaDotted = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${initialColVal}`,
  );
  if (resolvedSchemaDotted !== null) {
    const match = await tryValidateCountTarget(
      adapter,
      resolvedSchemaDotted.table,
      resolvedSchemaDotted.column,
    );
    if (match !== undefined) return match;
  }

  const splitCol =
    splitDottedTableColumn(initialColVal) ??
    splitDottedTableColumn(unquoteIdentifier(initialColVal));
  if (splitCol === null) return undefined;
  return findFirstSequential(
    [
      `${effectiveTable}.${splitCol.table}`,
      `${splitCol.table}.${effectiveTable}`,
    ],
    (cand) => tryValidateCountTarget(adapter, cand, splitCol.column),
  );
}

async function recoverCountSwappedDottedCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  normalizedInputCol: string,
  partA: string,
  partB: string,
): Promise<CountRecoveredTarget | undefined> {
  const resolvedSwappedDotted = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(normalizedInputCol)}.${effectiveTable}`,
  );
  if (resolvedSwappedDotted !== null) {
    const match = await tryValidateCountTarget(
      adapter,
      resolvedSwappedDotted.table,
      resolvedSwappedDotted.column,
    );
    if (match !== undefined) return match;
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      `${normalizedInputCol}.${partA}`,
      true,
    );
    return {
      effectiveTable: `${normalizedInputCol}.${partA}`,
      normalizedInputCol: partB,
      tableCheck,
    };
  } catch {
    return undefined;
  }
}

async function checkSpeculativeCountSchemaCombine(
  adapter: SqliteAdapter,
  params: unknown,
  candidateParams: unknown,
  partA: string,
  partB: string,
  normalizedInputCol: string | undefined,
): Promise<void> {
  if (
    typeof params !== "object" ||
    params === null ||
    Reflect.get(params, "_speculativeSchemaCombine") !== true
  ) {
    return;
  }
  let partAExists = false;
  try {
    await validateTableExists(adapter, partA, true);
    partAExists = true;
  } catch {
    // ignore
  }
  if (!partAExists) return;
  const preSpec = preprocessStatsCountInput(candidateParams);
  StatsCountCodeModeValidationSchema.parse({
    ...(isRecord(preSpec) ? preSpec : {}),
    table: partA,
    column: partB,
    distinct: normalizedInputCol,
  });
}

async function recoverCountCombinedDottedTable(
  adapter: SqliteAdapter,
  effectiveTable: string,
): Promise<CountRecoveredTarget | undefined> {
  let split =
    (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  if (split === null) return undefined;

  let candTbl: { schema: string; table: string } | undefined;
  try {
    candTbl = await validateTableExists(adapter, split.table, true);
  } catch {
    const innerSplit = splitDottedTableColumn(unquoteIdentifier(split.column));
    if (innerSplit !== null) {
      const combinedTable = `${split.table}.${innerSplit.table}`;
      try {
        candTbl = await validateTableExists(adapter, combinedTable, true);
        split = { table: combinedTable, column: innerSplit.column };
      } catch {
        // ignore
      }
    }
  }
  if (candTbl === undefined) return undefined;
  try {
    if (split.column !== "*" && split.column !== "1") {
      await validateColumnExists(adapter, split.table, split.column);
    }
    return {
      effectiveTable: split.table,
      normalizedInputCol: split.column,
      tableCheck: candTbl,
    };
  } catch {
    return undefined;
  }
}

async function recoverCountDottedTable(
  adapter: SqliteAdapter,
  params: unknown,
  candidateParams: unknown,
  effectiveTable: string,
  normalizedInputCol: string | undefined,
): Promise<CountRecoveredTarget | undefined> {
  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
  const swapped = `${partB}.${partA}`;
  try {
    const tableCheck = await validateTableExists(adapter, swapped, true);
    return { effectiveTable: swapped, normalizedInputCol, tableCheck };
  } catch {
    if (normalizedInputCol !== undefined && !normalizedInputCol.includes(".")) {
      const match = await recoverCountSwappedDottedCol(
        adapter,
        effectiveTable,
        normalizedInputCol,
        partA,
        partB,
      );
      if (match !== undefined) return match;
    }
  }
  await checkSpeculativeCountSchemaCombine(
    adapter,
    params,
    candidateParams,
    partA,
    partB,
    normalizedInputCol,
  );
  if (normalizedInputCol === undefined) {
    return recoverCountCombinedDottedTable(adapter, effectiveTable);
  }
  return undefined;
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_count`. */
export async function recoverStatsCountCodeModeTableTarget(
  adapter: SqliteAdapter,
  params: unknown,
  candidateParams: unknown,
  initialTable: string,
  initialCol: string | undefined,
  tableErr: unknown,
): Promise<CountRecoveredTarget> {
  let recovered: CountRecoveredTarget | undefined;
  if (
    initialCol !== undefined &&
    initialCol !== "*" &&
    initialCol !== "1" &&
    !initialTable.includes(".")
  ) {
    recovered = await recoverCountUnqualifiedWithCol(
      adapter,
      initialTable,
      initialCol,
    );
  } else if (initialTable.includes(".")) {
    recovered = await recoverCountDottedTable(
      adapter,
      params,
      candidateParams,
      initialTable,
      initialCol,
    );
  }
  if (recovered === undefined) throw tableErr;
  return recovered;
}

/** Code Mode fallback when a schema name was passed in `column` (`statsCount(table, schema)`). */
export async function recoverStatsCountColumnAsSwappedSchema(
  adapter: SqliteAdapter,
  effectiveTable: string,
  normalizedInputCol: string,
  colErr: unknown,
): Promise<{
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
}> {
  if (!effectiveTable.includes(".") && !normalizedInputCol.includes(".")) {
    const cleanCandSchema = unquoteIdentifier(normalizedInputCol.trim()).trim();
    const combinedSwapped = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
      effectiveTable.trim(),
    )
      ? `${cleanCandSchema}.${effectiveTable.trim()}`
      : `"${cleanCandSchema}"."${unquoteIdentifier(effectiveTable.trim()).replace(/"/g, '""')}"`;
    try {
      const swappedTbl = await validateTableExists(
        adapter,
        combinedSwapped,
        true,
      );
      return { effectiveTable: combinedSwapped, tableCheck: swappedTbl };
    } catch {
      throw colErr;
    }
  }
  throw colErr;
}
