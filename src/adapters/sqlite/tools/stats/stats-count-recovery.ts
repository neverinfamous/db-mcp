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

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_count`. */
export async function recoverStatsCountCodeModeTableTarget(
  adapter: SqliteAdapter,
  params: unknown,
  candidateParams: unknown,
  initialTable: string,
  initialCol: string | undefined,
  tableErr: unknown,
): Promise<{
  effectiveTable: string;
  normalizedInputCol: string | undefined;
  tableCheck: { schema: string; table: string };
}> {
  let effectiveTable = initialTable;
  let normalizedInputCol = initialCol;
  let recovered: { schema: string; table: string } | undefined;

  if (
    normalizedInputCol !== undefined &&
    normalizedInputCol !== "*" &&
    normalizedInputCol !== "1" &&
    !effectiveTable.includes(".")
  ) {
    const initialColVal = normalizedInputCol;
    for (const candidate of [
      `${effectiveTable}.${initialColVal}`,
      `${initialColVal}.${effectiveTable}`,
    ]) {
      try {
        recovered = await validateTableExists(adapter, candidate, true);
        effectiveTable = candidate;
        normalizedInputCol = undefined;
        break;
      } catch {
        // try next candidate
      }
    }
    if (!recovered && initialColVal.includes(".")) {
      const resolvedSchemaDotted = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveTable)}.${initialColVal}`,
      );
      if (resolvedSchemaDotted !== null) {
        try {
          const candTbl = await validateTableExists(
            adapter,
            resolvedSchemaDotted.table,
            true,
          );
          if (
            resolvedSchemaDotted.column !== "*" &&
            resolvedSchemaDotted.column !== "1"
          ) {
            await validateColumnExists(
              adapter,
              resolvedSchemaDotted.table,
              resolvedSchemaDotted.column,
            );
          }
          recovered = candTbl;
          effectiveTable = resolvedSchemaDotted.table;
          normalizedInputCol = resolvedSchemaDotted.column;
        } catch {
          // ignore
        }
      }
      const splitCol = !recovered
        ? (splitDottedTableColumn(initialColVal) ??
          splitDottedTableColumn(unquoteIdentifier(initialColVal)))
        : null;
      if (splitCol !== null) {
        for (const candidate of [
          `${effectiveTable}.${splitCol.table}`,
          `${splitCol.table}.${effectiveTable}`,
        ]) {
          try {
            const candTbl = await validateTableExists(adapter, candidate, true);
            if (splitCol.column !== "*" && splitCol.column !== "1") {
              await validateColumnExists(adapter, candidate, splitCol.column);
            }
            recovered = candTbl;
            effectiveTable = candidate;
            normalizedInputCol = splitCol.column;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
  } else if (effectiveTable.includes(".")) {
    const splitTbl =
      splitDottedTableColumn(effectiveTable) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveTable));
    const dotIdx = effectiveTable.indexOf(".");
    const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
    const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
    const swapped = `${partB}.${partA}`;
    try {
      recovered = await validateTableExists(adapter, swapped, true);
      effectiveTable = swapped;
    } catch {
      if (
        normalizedInputCol !== undefined &&
        !normalizedInputCol.includes(".")
      ) {
        const resolvedSwappedDotted = await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(normalizedInputCol)}.${effectiveTable}`,
        );
        if (resolvedSwappedDotted !== null) {
          try {
            const candTbl = await validateTableExists(
              adapter,
              resolvedSwappedDotted.table,
              true,
            );
            if (
              resolvedSwappedDotted.column !== "*" &&
              resolvedSwappedDotted.column !== "1"
            ) {
              await validateColumnExists(
                adapter,
                resolvedSwappedDotted.table,
                resolvedSwappedDotted.column,
              );
            }
            recovered = candTbl;
            effectiveTable = resolvedSwappedDotted.table;
            normalizedInputCol = resolvedSwappedDotted.column;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          try {
            recovered = await validateTableExists(
              adapter,
              `${normalizedInputCol}.${partA}`,
              true,
            );
            effectiveTable = `${normalizedInputCol}.${partA}`;
            normalizedInputCol = partB;
          } catch {
            // ignore
          }
        }
      }
    }
    if (
      !recovered &&
      typeof params === "object" &&
      params !== null &&
      Reflect.get(params, "_speculativeSchemaCombine") === true
    ) {
      let partAExists = false;
      try {
        await validateTableExists(adapter, partA, true);
        partAExists = true;
      } catch {
        // ignore
      }
      if (partAExists) {
        const preSpec = preprocessStatsCountInput(candidateParams);
        StatsCountCodeModeValidationSchema.parse({
          ...(isRecord(preSpec) ? preSpec : {}),
          table: partA,
          column: partB,
          distinct: normalizedInputCol,
        });
      }
    }
    if (!recovered && normalizedInputCol === undefined) {
      let split =
        (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
        splitDottedTableColumn(effectiveTable) ??
        splitDottedTableColumn(unquoteIdentifier(effectiveTable));
      if (split !== null) {
        let candTbl: { schema: string; table: string } | undefined;
        try {
          candTbl = await validateTableExists(adapter, split.table, true);
        } catch {
          const innerSplit = splitDottedTableColumn(
            unquoteIdentifier(split.column),
          );
          if (innerSplit !== null) {
            const combinedTable = `${split.table}.${innerSplit.table}`;
            try {
              candTbl = await validateTableExists(adapter, combinedTable, true);
              split = {
                table: combinedTable,
                column: innerSplit.column,
              };
            } catch {
              // ignore
            }
          }
        }
        if (candTbl !== undefined) {
          try {
            if (split.column !== "*" && split.column !== "1") {
              await validateColumnExists(adapter, split.table, split.column);
            }
            recovered = candTbl;
            effectiveTable = split.table;
            normalizedInputCol = split.column;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  if (!recovered) throw tableErr;
  return { effectiveTable, normalizedInputCol, tableCheck: recovered };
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
