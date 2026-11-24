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
import { findFirstSequential } from "./async-helpers.js";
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

interface BasicRecoveredTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}

async function tryValidateBasicTarget(
  adapter: SqliteAdapter,
  table: string,
  column: string,
): Promise<BasicRecoveredTarget | undefined> {
  try {
    const tableCheck = await validateTableExists(adapter, table, true);
    return { effectiveTable: table, effectiveColumn: column, tableCheck };
  } catch {
    return undefined;
  }
}

async function recoverUnqualifiedBasicTarget(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<BasicRecoveredTarget | undefined> {
  const resolvedSchemaDotted = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${effectiveColumn}`,
  );
  if (resolvedSchemaDotted !== null) {
    const direct = await tryValidateBasicTarget(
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
    (candidate) => tryValidateBasicTarget(adapter, candidate, splitCol.column),
  );
}

async function assertSpeculativeSchemaCombineBasic(
  adapter: SqliteAdapter,
  params: unknown,
  partA: string,
  partB: string,
  effectiveColumn: string,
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

async function recoverDottedBasicTarget(
  adapter: SqliteAdapter,
  params: unknown,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<BasicRecoveredTarget | undefined> {
  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);

  const swapped = await tryValidateBasicTarget(
    adapter,
    `${partB}.${partA}`,
    effectiveColumn,
  );
  if (swapped !== undefined) return swapped;

  if (!effectiveColumn.includes(".")) {
    const resolvedSwappedDotted = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveColumn)}.${effectiveTable}`,
    );
    if (resolvedSwappedDotted !== null) {
      const match = await tryValidateBasicTarget(
        adapter,
        resolvedSwappedDotted.table,
        resolvedSwappedDotted.column,
      );
      if (match !== undefined) return match;
    }
    const prefixed = await tryValidateBasicTarget(
      adapter,
      `${effectiveColumn}.${partA}`,
      partB,
    );
    if (prefixed !== undefined) return prefixed;
  }

  await assertSpeculativeSchemaCombineBasic(
    adapter,
    params,
    partA,
    partB,
    effectiveColumn,
  );
  return undefined;
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_basic`. */
export async function recoverBasicStatsCodeModeTableTarget(
  adapter: SqliteAdapter,
  params: unknown,
  initialTable: string,
  initialColumn: string,
  tableErr: unknown,
): Promise<BasicRecoveredTarget> {
  let recovered: BasicRecoveredTarget | undefined;
  if (!initialTable.includes(".") && initialColumn.includes(".")) {
    recovered = await recoverUnqualifiedBasicTarget(
      adapter,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined && initialTable.includes(".")) {
    recovered = await recoverDottedBasicTarget(
      adapter,
      params,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined) throw tableErr;
  return recovered;
}
