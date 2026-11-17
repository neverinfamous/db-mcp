/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_basic
 *
 * Isolates Code Mode-only positional, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_basic` so Direct MCP
 * calls validate literally. Also exports shared raw Code Mode target-reference
 * extractors for `stats-count-recovery.ts`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessBasicStatsInput } from "../../schemas/stats.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
} from "./helpers.js";

/** Return true if a raw Code Mode target field is absent or blank. */
export const isUnsetCodeModeStr = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** Extract raw table/column/schema alias values from an unwrapped Code Mode object. */
export function extractRawCodeModeTargetRefs(raw: Record<string, unknown>): {
  rawTable: unknown;
  rawCol: unknown;
  rawSchema: unknown;
} {
  return {
    rawTable:
      raw["table"] ??
      raw["tableName"] ??
      raw["tbl"] ??
      raw["name"] ??
      raw["table_name"],
    rawCol:
      raw["column"] ??
      raw["columnName"] ??
      raw["col"] ??
      raw["field"] ??
      raw["valueColumn"] ??
      raw["targetColumn"] ??
      raw["column_name"] ??
      raw["value_column"] ??
      raw["target_column"],
    rawSchema: raw["schema"] ?? raw["database"] ?? raw["db"] ?? raw["alias"],
  };
}

/** Prepare Code Mode candidate parameters for `sqlite_stats_basic`. */
export async function prepareBasicStatsCodeModeCandidate(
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
  const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsBasic");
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
        const pre = preprocessBasicStatsInput(params);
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
        const pre = preprocessBasicStatsInput(params);
        if (isRecord(pre)) {
          candidateParams = { ...pre, table: split.table, column: split.column };
        }
      }
    }
  }

  return { candidateParams, unsplitTableOrColumnInput };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_basic`. */
export async function recoverBasicStatsCodeModeTableTarget(
  adapter: SqliteAdapter,
  params: unknown,
  initialTable: string,
  initialColumn: string,
  tableErr: unknown,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  let effectiveTable = initialTable;
  let effectiveColumn = initialColumn;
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
    try {
      recovered = await validateTableExists(adapter, `${partB}.${partA}`, true);
      effectiveTable = `${partB}.${partA}`;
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
        await validateColumnExists(adapter, partA, partB);
        await validateNumericColumn(adapter, partA, partB);
        throw new ValidationError(
          `Invalid WHERE clause or schema parameter '${effectiveColumn}'`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid SQL WHERE expression or condition object as the third argument",
          },
        );
      }
    }
  }

  if (!recovered) throw tableErr;
  return { effectiveTable, effectiveColumn, tableCheck: recovered };
}
