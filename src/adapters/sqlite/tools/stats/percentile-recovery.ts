/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_percentile
 *
 * Isolates Code Mode-only positional, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_percentile` so Direct MCP
 * calls validate literally.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessPercentileCodeModeInput } from "../../schemas/stats.js";
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "../../schemas/stats/basic-count-codemode-preprocess.js";
import { hasDeepDirtyPercentileValue } from "../../schemas/stats/percentile-corr-coercion.js";
import { unwrapPercentileCodeModeContainer } from "../../schemas/stats/percentile-corr-preprocess.js";
import { findFirstSequential } from "./async-helpers.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
} from "./helpers.js";

const isUnsetPercentileStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim() === "");

function pickFirstNonBlank(
  unwrappedRaw: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  for (const k of keys) {
    const val = unwrapSingleStatsValue(unwrappedRaw[k]);
    if (!isUnsetPercentileStr(val)) return val;
  }
  return undefined;
}

/** Prepare Code Mode candidate parameters for `sqlite_stats_percentile`. */
export async function preparePercentileCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  if (hasDeepDirtyPercentileValue(params, false)) {
    return {
      candidateParams: INVALID_STATS_INPUT,
      unsplitTableOrColumnInput: undefined,
    };
  }
  const unwrappedRaw = unwrapPercentileCodeModeContainer(params);
  if (!isRecord(unwrappedRaw)) {
    return { candidateParams: params, unsplitTableOrColumnInput: undefined };
  }

  const rawTable = pickFirstNonBlank(unwrappedRaw, [
    "table",
    "tableName",
    "tbl",
    "name",
    "table_name",
  ]);
  const rawCol = pickFirstNonBlank(unwrappedRaw, [
    "column",
    "columnName",
    "col",
    "field",
    "valueColumn",
    "targetColumn",
    "column_name",
    "value_column",
    "target_column",
  ]);
  const rawSchema = pickFirstNonBlank(unwrappedRaw, [
    "schema",
    "database",
    "db",
    "alias",
  ]);

  const dottedRef =
    typeof rawTable === "string" && rawCol === undefined && rawTable.includes(".")
      ? rawTable
      : typeof rawCol === "string" && rawTable === undefined && rawCol.includes(".")
        ? rawCol
        : undefined;
  if (dottedRef === undefined) {
    return { candidateParams: params, unsplitTableOrColumnInput: undefined };
  }

  const split = await resolveDottedWithOptionalSchema(
    adapter,
    dottedRef,
    rawSchema,
  );
  let candidateParams: unknown = params;
  if (split !== null) {
    const pre = preprocessPercentileCodeModeInput(params);
    if (isRecord(pre)) {
      candidateParams = { ...pre, table: split.table, column: split.column };
    }
  }
  return { candidateParams, unsplitTableOrColumnInput: dottedRef };
}

interface PercentileRecoveredTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}

const fmtPercentileRef = (s: string): string =>
  s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
    ? quoteSingleIdentifier(unquoteIdentifier(s))
    : s;

async function tryValidatePercentileTarget(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  verifyColumn = false,
): Promise<PercentileRecoveredTarget | undefined> {
  try {
    const tableCheck = await validateTableExists(adapter, table, true);
    if (verifyColumn) {
      await validateColumnExists(adapter, table, column);
    }
    return { effectiveTable: table, effectiveColumn: column, tableCheck };
  } catch {
    return undefined;
  }
}

async function recoverPercentileUnqualified(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<PercentileRecoveredTarget | undefined> {
  const resolvedFromSchemaAndCol = await resolveDottedTableAndColumn(
    adapter,
    `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
  );
  if (resolvedFromSchemaAndCol !== null) {
    const direct = await tryValidatePercentileTarget(
      adapter,
      resolvedFromSchemaAndCol.table,
      resolvedFromSchemaAndCol.column,
    );
    if (direct !== undefined) return direct;
  }
  const splitCol =
    (await resolveDottedTableAndColumn(adapter, effectiveColumn)) ??
    splitDottedTableColumn(effectiveColumn) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
  if (splitCol === null) return undefined;
  const colTblRef = fmtPercentileRef(splitCol.table);
  return findFirstSequential(
    [`${effectiveTable}.${colTblRef}`, `${colTblRef}.${effectiveTable}`],
    (candidate) =>
      tryValidatePercentileTarget(adapter, candidate, splitCol.column),
  );
}

async function recoverPercentileDotted(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
): Promise<PercentileRecoveredTarget | undefined> {
  if (!effectiveColumn.includes(".")) {
    const resolvedFromColSchemaAndTbl = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveColumn)}.${unquoteIdentifier(effectiveTable)}`,
    );
    if (resolvedFromColSchemaAndTbl !== null) {
      const match = await tryValidatePercentileTarget(
        adapter,
        resolvedFromColSchemaAndTbl.table,
        resolvedFromColSchemaAndTbl.column,
      );
      if (match !== undefined) return match;
    }
  }

  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const dotIdx = effectiveTable.indexOf(".");
  const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
  const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);

  const swapped = await tryValidatePercentileTarget(
    adapter,
    `${fmtPercentileRef(partB)}.${fmtPercentileRef(partA)}`,
    effectiveColumn,
  );
  if (swapped !== undefined) return swapped;

  if (!effectiveColumn.includes(".")) {
    const qualified = await tryValidatePercentileTarget(
      adapter,
      `${effectiveColumn}.${fmtPercentileRef(partA)}`,
      partB,
    );
    if (qualified !== undefined) return qualified;
  }

  const resolvedCombined = await resolveDottedTableAndColumn(
    adapter,
    `${effectiveTable}.${effectiveColumn}`,
  );
  if (resolvedCombined !== null) {
    const combinedMatch = await tryValidatePercentileTarget(
      adapter,
      resolvedCombined.table,
      resolvedCombined.column,
      true,
    );
    if (combinedMatch !== undefined) return combinedMatch;
  }

  const specSplit =
    (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
    splitDottedTableColumn(effectiveTable);
  if (specSplit !== null) {
    const specCheck = await tryValidatePercentileTarget(
      adapter,
      specSplit.table,
      specSplit.column,
    );
    if (specCheck !== undefined) {
      await validateColumnExists(adapter, specSplit.table, specSplit.column);
      await validateNumericColumn(adapter, specSplit.table, specSplit.column);
      throw new ValidationError(
        `percentiles: Invalid input '${effectiveColumn}' (expected percentile number/array between 0 and 100 or a valid WHERE clause)`,
      );
    }
  }
  return undefined;
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_percentile`. */
export async function recoverPercentileCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialColumn: string,
  unsplitTableOrColumnInput: string | undefined,
  tableErr: unknown,
): Promise<PercentileRecoveredTarget> {
  if (unsplitTableOrColumnInput !== undefined) {
    const unsplitCheck = await tryValidatePercentileTarget(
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

  let recovered: PercentileRecoveredTarget | undefined;
  if (!initialTable.includes(".") && initialColumn.includes(".")) {
    recovered = await recoverPercentileUnqualified(
      adapter,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined && initialTable.includes(".")) {
    recovered = await recoverPercentileDotted(
      adapter,
      initialTable,
      initialColumn,
    );
  }
  if (recovered === undefined) throw tableErr;
  return recovered;
}
