/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_histogram
 *
 * Isolates Code Mode-only positional, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_histogram` so Direct MCP
 * calls validate literally.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessHistogramCodeModeInput } from "../../schemas/stats.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import {
  extractRawCodeModeTargetRefs,
  isUnsetCodeModeStr,
} from "./basic-count-recovery.js";
import { findFirstSequential } from "./async-helpers.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
} from "./helpers.js";

/** Prepare Code Mode candidate parameters for `sqlite_stats_histogram`. */
export async function prepareHistogramCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  if (hasDeepDirtyStatsValue(params, true)) {
    return {
      candidateParams: INVALID_STATS_INPUT,
      unsplitTableOrColumnInput: undefined,
    };
  }
  const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsHistogram");
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown = params;

  if (isRecord(unwrappedRaw)) {
    const { rawTable, rawCol, rawSchema } =
      extractRawCodeModeTargetRefs(unwrappedRaw);
    if (
      typeof rawTable === "string" &&
      isUnsetCodeModeStr(rawCol) &&
      rawTable.includes(".")
    ) {
      unsplitTableOrColumnInput = rawTable;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        rawTable,
        rawSchema,
      );
      if (split !== null) {
        const pre = preprocessHistogramCodeModeInput(params);
        if (isRecord(pre)) {
          candidateParams = { ...pre, table: split.table, column: split.column };
        }
      }
    } else if (
      typeof rawCol === "string" &&
      isUnsetCodeModeStr(rawTable) &&
      rawCol.includes(".")
    ) {
      unsplitTableOrColumnInput = rawCol;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        rawCol,
        rawSchema,
      );
      if (split !== null) {
        const pre = preprocessHistogramCodeModeInput(params);
        if (isRecord(pre)) {
          candidateParams = { ...pre, table: split.table, column: split.column };
        }
      }
    }
  }

  return { candidateParams, unsplitTableOrColumnInput };
}

interface HistogramRecoveredTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}

async function tryValidateHistogramTable(
  adapter: SqliteAdapter,
  table: string,
  column: string,
): Promise<HistogramRecoveredTarget | undefined> {
  try {
    const tableCheck = await validateTableExists(adapter, table, true);
    return { effectiveTable: table, effectiveColumn: column, tableCheck };
  } catch {
    return undefined;
  }
}

async function recoverHistogramUnqualified(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<HistogramRecoveredTarget | undefined> {
  const resolvedSchemaDotted = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${effectiveColumn}`,
  );
  if (resolvedSchemaDotted !== null) {
    const direct = await tryValidateHistogramTable(
      adapter,
      resolvedSchemaDotted.table,
      resolvedSchemaDotted.column,
    );
    if (direct !== undefined) return direct;
  }
  const splitCol =
    splitDottedTableColumn(effectiveColumn) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
  if (splitCol === null) return undefined;
  return findFirstSequential(
    [
      `${effectiveTable}.${splitCol.table}`,
      `${splitCol.table}.${effectiveTable}`,
    ],
    (candidate) =>
      tryValidateHistogramTable(adapter, candidate, splitCol.column),
  );
}

async function recoverHistogramDotted(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<HistogramRecoveredTarget | undefined> {
  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
  const swappedTbl = partA.includes(".")
    ? `"${unquoteIdentifier(partB).replace(/"/g, '""')}"."${unquoteIdentifier(partA).replace(/"/g, '""')}"`
    : `${partB}.${partA}`;

  const swapped = await tryValidateHistogramTable(
    adapter,
    swappedTbl,
    effectiveColumn,
  );
  if (swapped !== undefined) return swapped;

  if (!effectiveColumn.includes(".")) {
    const resolvedSwappedDotted = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveColumn)}.${effectiveTable}`,
    );
    if (resolvedSwappedDotted !== null) {
      const match = await tryValidateHistogramTable(
        adapter,
        resolvedSwappedDotted.table,
        resolvedSwappedDotted.column,
      );
      if (match !== undefined) return match;
    }
    const prefixed = await tryValidateHistogramTable(
      adapter,
      `${effectiveColumn}.${partA}`,
      partB,
    );
    if (prefixed !== undefined) return prefixed;
  }

  const split =
    (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
    splitDottedTableColumn(effectiveTable);
  if (split !== null) {
    const splitCheck = await tryValidateHistogramTable(adapter, split.table, split.column);
    if (splitCheck !== undefined) {
      await validateColumnExists(adapter, split.table, split.column);
      await validateNumericColumn(adapter, split.table, split.column);
      throw new ValidationError(
        `buckets: Invalid input '${effectiveColumn}' (expected integer between 1 and 100 or a valid WHERE clause)`,
      );
    }
  }
  return undefined;
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_histogram`. */
export async function recoverHistogramCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialColumn: string,
  unsplitTableOrColumnInput: string | undefined,
  tableErr: unknown,
): Promise<HistogramRecoveredTarget> {
  if (unsplitTableOrColumnInput !== undefined) {
    const unsplitCheck = await tryValidateHistogramTable(
      adapter,
      unsplitTableOrColumnInput,
      initialColumn,
    );
    if (unsplitCheck !== undefined) {
      throw new ValidationError(
        "column: Invalid input: expected string, received undefined",
      );
    }
  }

  let recovered: HistogramRecoveredTarget | undefined;
  if (!initialTable.includes(".") && initialColumn.includes(".")) {
    recovered = await recoverHistogramUnqualified(
      adapter,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined && initialTable.includes(".")) {
    recovered = await recoverHistogramDotted(
      adapter,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined) throw tableErr;
  return recovered;
}
