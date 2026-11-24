/**
 * Extracted shallow helpers for Native SQLite cumulative window Code Mode
 * recovery (`sqlite_window_running_total` and `sqlite_window_moving_avg`).
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";

export interface CumulativeWindowTargetInput {
  schema?: string | undefined;
  table: string;
  column: string;
  orderBy: string;
  partitionBy?: string | undefined;
  selectColumns?: string[] | undefined;
}

export interface TableCheckResult {
  schema?: string;
  table: string;
}

const QUOTED_SEGMENT_RE =
  /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g;
const ORDER_MODIFIER_TOKEN_RE = /\S+\s+(?:asc|desc|nulls)\b/i;
export const CUMULATIVE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Shift `table`/`column`/`orderBy`/`partitionBy`/`selectColumns` when positional
 * Code Mode inputs omitted an explicit schema and shifted arguments right.
 */
export async function applyNativeCumulativeSchemaShift(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  resolvedTableRef: string,
  rawSelectColumnsWasSingleString: boolean,
): Promise<void> {
  const maskedOrder = input.orderBy.trim().replace(QUOTED_SEGMENT_RE, "col");
  const orderHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedOrder);
  input.table = resolvedTableRef;
  if (orderHasModifier && input.partitionBy !== undefined) {
    input.column = input.partitionBy;
    input.partitionBy = undefined;
  } else if (input.partitionBy !== undefined) {
    input.column = input.orderBy;
    input.orderBy = input.partitionBy;
    input.partitionBy = undefined;
  }
  if (
    input.partitionBy === undefined &&
    rawSelectColumnsWasSingleString &&
    input.selectColumns !== undefined &&
    input.selectColumns.length >= 1
  ) {
    const candidatePart = input.selectColumns.join(", ");
    try {
      await validatePartitionByColumns(adapter, input.table, candidatePart);
      input.partitionBy = candidatePart;
      input.selectColumns = undefined;
    } catch {
      // keep selectColumns as-is
    }
  }
}

/** Assert unsplit candidate does not match a valid unqualified table. */
export async function assertUnsplitCumulativeNotFound(
  adapter: NativeSqliteAdapter,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
): Promise<void> {
  if (unsplitTableCandidate === undefined) {
    return;
  }
  let unsplitExists = false;
  try {
    await validateWindowTableExists(adapter, unsplitTableCandidate, true);
    unsplitExists = true;
  } catch {
    // ignore
  }
  if (unsplitExists) {
    throw new ValidationError(
      `${unsplitMissingField}: Invalid input: expected string, received undefined`,
      "VALIDATION_ERROR",
    );
  }
}

const tryRecoverDottedSwappedOrSchema = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
): Promise<TableCheckResult | undefined> => {
  const swappedRes = await tryResolveNativeWindowDottedSwappedOrSchemaCol(
    adapter,
    input.table,
    input.column,
  );
  if (swappedRes !== undefined) {
    input.table = swappedRes.resolvedTable;
    if (swappedRes.swappedCol !== undefined) {
      input.column = swappedRes.swappedCol;
    }
    return swappedRes.tableCheck;
  }
  const parsedFailed = parseTableReference(input.table);
  if (
    parsedFailed.schema === undefined ||
    parsedFailed.schema === "" ||
    parsedFailed.table === ""
  ) {
    return undefined;
  }
  try {
    const candCheck = await validateWindowTableExists(
      adapter,
      parsedFailed.table,
      true,
    );
    await validateColumnInTable(
      adapter,
      parsedFailed.table,
      parsedFailed.schema,
    );
    await validateOrderByColumns(adapter, parsedFailed.table, input.column);
    input.partitionBy ??= input.orderBy;
    input.orderBy = input.column;
    input.column = parsedFailed.schema;
    input.table = parsedFailed.table;
    return candCheck;
  } catch {
    return undefined;
  }
};

const tryRecoverDottedSplitSchemaCol = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  splitTblCol: { table: string; column: string },
): Promise<TableCheckResult | undefined> => {
  const cleanColSchema = unquoteIdentifier(input.column.trim());
  if (
    input.partitionBy !== undefined ||
    !CUMULATIVE_IDENT_RE.test(cleanColSchema)
  ) {
    return undefined;
  }
  const schemaTableCandidate = `${cleanColSchema}.${splitTblCol.table}`;
  const candCheck = await tryValidateWindowTable(adapter, schemaTableCandidate);
  if (candCheck === undefined) {
    return undefined;
  }
  input.table = schemaTableCandidate;
  input.column = splitTblCol.column;
  return candCheck;
};

const tryRecoverRecombinedTable = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  splitTblCol: { table: string; column: string },
  rawSelectColumnsWasSingleString: boolean,
): Promise<TableCheckResult | undefined> => {
  if (input.partitionBy === undefined) {
    return undefined;
  }
  const cleanSplitTable = unquoteIdentifier(splitTblCol.table);
  const recombinedCandidates = [
    ...(CUMULATIVE_IDENT_RE.test(cleanSplitTable)
      ? [
          `${cleanSplitTable}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTblCol.column)}.${unquoteIdentifier(input.column.trim())}`)}`,
        ]
      : []),
    quoteSingleIdentifier(
      `${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`,
    ),
  ];
  const matched = await recombinedCandidates.reduce<
    Promise<{ tableCheck: TableCheckResult; table: string } | undefined>
  >(async (accPromise, recombinedTable) => {
    const prev = await accPromise;
    if (prev !== undefined) {
      return prev;
    }
    const recombinedCheck = await tryValidateWindowTable(
      adapter,
      recombinedTable,
    );
    return recombinedCheck
      ? { tableCheck: recombinedCheck, table: recombinedTable }
      : undefined;
  }, Promise.resolve(undefined));
  if (matched === undefined) {
    return undefined;
  }
  await applyNativeCumulativeSchemaShift(
    adapter,
    input,
    matched.table,
    rawSelectColumnsWasSingleString,
  );
  return matched.tableCheck;
};

const applyDottedSplitColumnSwap = (
  input: CumulativeWindowTargetInput,
  resolvedSplitTable: string,
  splitColumn: string,
): void => {
  if (input.partitionBy !== undefined && input.selectColumns === undefined) {
    const extraSelect = input.partitionBy
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (extraSelect.length > 0) {
      input.selectColumns = extraSelect;
    }
  }
  const maskedCol = input.column.trim().replace(QUOTED_SEGMENT_RE, "col");
  const colHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedCol);
  const maskedOrd = input.orderBy.trim().replace(QUOTED_SEGMENT_RE, "col");
  const ordHasModifier = ORDER_MODIFIER_TOKEN_RE.test(maskedOrd);
  input.table = resolvedSplitTable;
  if (!colHasModifier && ordHasModifier) {
    input.partitionBy = input.column;
    input.column = splitColumn;
    return;
  }
  input.partitionBy = input.orderBy;
  input.orderBy = input.column;
  input.column = splitColumn;
};

const tryRecoverDottedSplitColumnSwap = async (
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  splitTblCol: { table: string; column: string },
): Promise<TableCheckResult | undefined> => {
  if (input.partitionBy !== undefined && input.selectColumns !== undefined) {
    return undefined;
  }
  const splitRes = await resolveNativeWindowSplitTableOrSwapped(
    adapter,
    splitTblCol.table,
  );
  if (splitRes === undefined) {
    return undefined;
  }
  try {
    await validateColumnInTable(
      adapter,
      splitRes.resolvedTable,
      splitTblCol.column,
    );
    applyDottedSplitColumnSwap(
      input,
      splitRes.resolvedTable,
      splitTblCol.column,
    );
    return splitRes.tableCheck;
  } catch {
    return undefined;
  }
};

/** Recover dotted `table` references across swapped/recombined/split forms. */
export async function recoverDottedCumulativeTableLookup(
  adapter: NativeSqliteAdapter,
  input: CumulativeWindowTargetInput,
  rawSelectColumnsWasSingleString: boolean,
  err: unknown,
): Promise<TableCheckResult> {
  const firstCheck = await tryRecoverDottedSwappedOrSchema(adapter, input);
  if (firstCheck !== undefined) {
    return firstCheck;
  }
  const splitTblCol =
    splitDottedTableColumn(input.table) ??
    splitDottedTableColumn(unquoteIdentifier(input.table));
  if (splitTblCol === null) {
    throw err;
  }
  const secondCheck = await tryRecoverDottedSplitSchemaCol(
    adapter,
    input,
    splitTblCol,
  );
  if (secondCheck !== undefined) {
    return secondCheck;
  }
  const thirdCheck = await tryRecoverRecombinedTable(
    adapter,
    input,
    splitTblCol,
    rawSelectColumnsWasSingleString,
  );
  if (thirdCheck !== undefined) {
    return thirdCheck;
  }
  const fourthCheck = await tryRecoverDottedSplitColumnSwap(
    adapter,
    input,
    splitTblCol,
  );
  if (fourthCheck !== undefined) {
    return fourthCheck;
  }
  throw err;
}

/** Recover explicit-schema lookup errors in Code Mode when `table.column` was split. */
export async function recoverExplicitCumulativeSchemaHelper(
  adapter: NativeSqliteAdapter,
  schema: string,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    const sqliteAdapter = asSqliteAdapter(adapter);
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
        schema,
        unsplitTableCandidate,
        "*",
        true,
      );
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        `${unsplitMissingField}: Invalid input: expected string, received undefined`,
        "VALIDATION_ERROR",
      );
    }
  }
  throw schemaErr;
}
