/**
 * Code Mode recovery helpers for Native SQLite cumulative window tools
 * (`sqlite_window_running_total` and `sqlite_window_moving_avg`).
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import type { PreparedCumulativeCodeMode } from "../../../sqlite/tools/stats/window/cumulative-recovery.js";
import {
  validateColumnInTable,
  validateWindowTableExists,
} from "./helpers.js";
import {
  applyNativeCumulativeSchemaShift,
  assertUnsplitCumulativeNotFound,
  CUMULATIVE_IDENT_RE,
  recoverDottedCumulativeTableLookup,
  recoverExplicitCumulativeSchemaHelper,
  type CumulativeWindowTargetInput,
  type TableCheckResult,
} from "./cumulative-recovery-helpers.js";

export type { CumulativeWindowTargetInput };
export { applyNativeCumulativeSchemaShift };

/**
 * Check whether an unsplit `table.column` actually matched an existing table
 * in `schema` and report the missing field as a Code Mode ValidationError.
 */
export async function recoverNativeCumulativeExplicitSchemaErr(
  adapter: NativeSqliteAdapter,
  schema: string,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  schemaErr: unknown,
): Promise<never> {
  return recoverExplicitCumulativeSchemaHelper(
    adapter,
    schema,
    unsplitTableCandidate,
    unsplitMissingField,
    schemaErr,
  );
}

const recoverPrefixSchemaWithDottedCol = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  cleanSchemaCandidate: string,
  err: unknown,
): Promise<TableCheckResult> => {
  const splitCol =
    splitDottedTableColumn(input.column) ??
    splitDottedTableColumn(unquoteIdentifier(input.column));
  if (splitCol === null) {
    throw err;
  }
  const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
  try {
    const tableCheck = await validateWindowTableExists(
      adapter,
      candidateTable,
      true,
    );
    input.table = candidateTable;
    input.column = splitCol.column;
    return tableCheck;
  } catch {
    throw err;
  }
};

const recoverShiftedPrefixSchema = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  cleanSchemaCandidate: string,
  rawSelectColumnsWasSingleString: boolean,
  err: unknown,
): Promise<TableCheckResult> => {
  const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
  try {
    const tableCheck = await validateWindowTableExists(
      adapter,
      candidateTable,
      true,
    );
    await applyNativeCumulativeSchemaShift(
      adapter,
      input,
      candidateTable,
      rawSelectColumnsWasSingleString,
    );
    return tableCheck;
  } catch {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (!CUMULATIVE_IDENT_RE.test(cleanColSchema)) {
      throw err;
    }
    const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
    try {
      const tableCheck = await validateWindowTableExists(
        adapter,
        swappedCandidate,
        true,
      );
      await applyNativeCumulativeSchemaShift(
        adapter,
        input,
        swappedCandidate,
        rawSelectColumnsWasSingleString,
      );
      return tableCheck;
    } catch {
      throw err;
    }
  }
};

/**
 * Recover table resolution in Code Mode across unsplit dotted names, swapped
 * `(table, schema)`, and positional schema-prefixed arguments.
 */
export async function recoverNativeCumulativeTableLookup(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  preprocessed: Pick<
    PreparedCumulativeCodeMode<CumulativeWindowTargetInput>,
    | "unsplitTableCandidate"
    | "unsplitMissingField"
    | "rawSelectColumnsWasSingleString"
  >,
  err: unknown,
): Promise<TableCheckResult> {
  const {
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  } = preprocessed;
  await assertUnsplitCumulativeNotFound(
    adapter,
    unsplitTableCandidate,
    unsplitMissingField,
  );
  if (input.table.includes(".")) {
    return recoverDottedCumulativeTableLookup(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      err,
    );
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (
    CUMULATIVE_IDENT_RE.test(cleanSchemaCandidate) &&
    input.column.includes(".")
  ) {
    return recoverPrefixSchemaWithDottedCol(
      adapter,
      input,
      cleanSchemaCandidate,
      err,
    );
  }
  if (
    CUMULATIVE_IDENT_RE.test(cleanSchemaCandidate) &&
    input.partitionBy !== undefined &&
    input.partitionBy.trim() !== ""
  ) {
    return recoverShiftedPrefixSchema(
      adapter,
      input,
      cleanSchemaCandidate,
      rawSelectColumnsWasSingleString,
      err,
    );
  }
  throw err;
}

const probeCandidateTable = async (
  adapter: NativeSqliteAdapter,
  candidateTable: string,
): Promise<TableCheckResult | undefined> => {
  try {
    return await validateWindowTableExists(adapter, candidateTable, true);
  } catch {
    return undefined;
  }
};

/**
 * Recover column validation in Code Mode when `table` and `schema` were swapped
 * or schema-prefixed.
 */
export async function recoverNativeCumulativeColumnErr(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  rawSelectColumnsWasSingleString: boolean,
  currentTableCheck: TableCheckResult | undefined,
  colErr: unknown,
): Promise<{
  tableCheck: TableCheckResult | undefined;
  resolvedCol: string;
}> {
  if (
    input.table.includes(".") ||
    input.partitionBy === undefined ||
    input.partitionBy.trim() === ""
  ) {
    throw colErr;
  }
  const cleanColSchema = unquoteIdentifier(input.column.trim());
  const cleanTableSchema = unquoteIdentifier(input.table.trim());
  const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
  const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
  const swappedCheck = CUMULATIVE_IDENT_RE.test(cleanColSchema)
    ? await probeCandidateTable(adapter, swappedCandidate)
    : undefined;
  const directCheck =
    swappedCheck === undefined && CUMULATIVE_IDENT_RE.test(cleanTableSchema)
      ? await probeCandidateTable(adapter, candidateTable)
      : undefined;
  const resolvedCandidate =
    swappedCheck !== undefined
      ? swappedCandidate
      : directCheck !== undefined
        ? candidateTable
        : undefined;
  if (resolvedCandidate === undefined) {
    throw colErr;
  }
  const tableCheck = swappedCheck ?? directCheck ?? currentTableCheck;
  await applyNativeCumulativeSchemaShift(
    adapter,
    input,
    resolvedCandidate,
    rawSelectColumnsWasSingleString,
  );
  const resolvedCol = await validateColumnInTable(
    adapter,
    input.table,
    input.column,
  );
  return { tableCheck, resolvedCol };
}
