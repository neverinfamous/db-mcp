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

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_histogram`. */
export async function recoverHistogramCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialColumn: string,
  unsplitTableOrColumnInput: string | undefined,
  tableErr: unknown,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  let effectiveTable = initialTable;
  let effectiveColumn = initialColumn;

  if (unsplitTableOrColumnInput !== undefined) {
    let unsplitTableExists = false;
    try {
      await validateTableExists(adapter, unsplitTableOrColumnInput, true);
      unsplitTableExists = true;
    } catch {
      // ignore
    }
    if (unsplitTableExists) {
      throw new ValidationError(
        "column: Invalid input: expected string, received undefined",
      );
    }
  }

  let recovered: { schema: string; table: string } | undefined;
  if (!effectiveTable.includes(".") && effectiveColumn.includes(".")) {
    const resolvedSchemaDotted = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveTable)}.${effectiveColumn}`,
    );
    if (resolvedSchemaDotted !== null) {
      try {
        recovered = await validateTableExists(
          adapter,
          resolvedSchemaDotted.table,
          true,
        );
        effectiveTable = resolvedSchemaDotted.table;
        effectiveColumn = resolvedSchemaDotted.column;
      } catch {
        // ignore
      }
    }
    const splitCol = !recovered
      ? (splitDottedTableColumn(effectiveColumn) ??
        splitDottedTableColumn(unquoteIdentifier(effectiveColumn)))
      : null;
    if (splitCol !== null) {
      for (const candidate of [
        `${effectiveTable}.${splitCol.table}`,
        `${splitCol.table}.${effectiveTable}`,
      ]) {
        try {
          recovered = await validateTableExists(adapter, candidate, true);
          effectiveTable = candidate;
          effectiveColumn = splitCol.column;
          break;
        } catch {
          // ignore
        }
      }
    }
  }

  if (!recovered && effectiveTable.includes(".")) {
    const splitTbl =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
    const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
    const swappedTbl = partA.includes(".")
      ? `"${unquoteIdentifier(partB)}"."${unquoteIdentifier(partA).replace(/"/g, '""')}"`
      : `${partB}.${partA}`;
    try {
      recovered = await validateTableExists(adapter, swappedTbl, true);
      effectiveTable = swappedTbl;
    } catch {
      if (!effectiveColumn.includes(".")) {
        const resolvedSwappedDotted = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(effectiveColumn)}.${effectiveTable}`,
        );
        if (resolvedSwappedDotted !== null) {
          try {
            recovered = await validateTableExists(
              adapter,
              resolvedSwappedDotted.table,
              true,
            );
            effectiveTable = resolvedSwappedDotted.table;
            effectiveColumn = resolvedSwappedDotted.column;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${effectiveColumn}.${partA}`,
              true,
            );
            effectiveTable = `${effectiveColumn}.${partA}`;
            effectiveColumn = partB;
          } catch {
            // ignore
          }
        }
      }
    }
    if (!recovered) {
      const split =
        (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
        splitDottedTableColumn(effectiveTable);
      if (split !== null) {
        let splitTableExists = false;
        try {
          await validateTableExists(adapter, split.table, true);
          splitTableExists = true;
        } catch {
          // ignore
        }
        if (splitTableExists) {
          await validateColumnExists(adapter, split.table, split.column);
          await validateNumericColumn(adapter, split.table, split.column);
          throw new ValidationError(
            `buckets: Invalid input '${effectiveColumn}' (expected integer between 1 and 100 or a valid WHERE clause)`,
          );
        }
      }
    }
  }

  if (!recovered) throw tableErr;
  return { effectiveTable, effectiveColumn, tableCheck: recovered };
}
