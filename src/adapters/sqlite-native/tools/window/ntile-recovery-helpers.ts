/**
 * Extracted helpers for Native SQLite `sqlite_window_ntile` Code Mode recovery.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  splitNtileDottedRef,
  type WindowNtileInput,
} from "../../../sqlite/schemas/stats/window-ntile.js";
import { resolveDottedWithOptionalSchema } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateOrderByColumns,
  validatePartitionByColumns,
} from "./helpers.js";

export interface NtileTableCheck {
  schema?: string;
  table: string;
}

export const NTILE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

/** Sequentially probe candidate `{ table, ... }` entries and return the first valid table. */
export async function findFirstValidNtileCandidate<T extends { table: string }>(
  adapter: NativeSqliteAdapter,
  candidates: readonly T[],
): Promise<{ candidate: T; check: NtileTableCheck } | undefined> {
  return candidates.reduce<
    Promise<{ candidate: T; check: NtileTableCheck } | undefined>
  >(async (accPromise, cand) => {
    const prev = await accPromise;
    if (prev !== undefined) {
      return prev;
    }
    const check = await tryValidateWindowTable(adapter, cand.table);
    return check ? { candidate: cand, check } : undefined;
  }, Promise.resolve(undefined));
}

/** Split a dotted `orderBy` reference against database metadata or static fallback. */
export async function splitNtileOrderRefWithDb(
  adapter: NativeSqliteAdapter,
  schemaArg: unknown,
  rawVal: string,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawVal.trim();
  const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
  const modSuffix = modMatch?.[1];
  const baseRef = modMatch
    ? trimmed.slice(0, modMatch.index).trim()
    : trimmed;
  const dbSplit = await resolveDottedWithOptionalSchema(
    asSqliteAdapter(adapter),
    baseRef,
    schemaArg,
    true,
  );
  if (dbSplit !== null) {
    return {
      table: dbSplit.table,
      column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
    };
  }
  return splitNtileDottedRef(rawVal);
}

const tryRecoverDottedSplitOrder = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  splitTbl: { table: string; column: string },
): Promise<NtileTableCheck | undefined> => {
  const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
  if (
    input.partitionBy !== undefined ||
    !NTILE_IDENT_RE.test(cleanOrderSchema)
  ) {
    return undefined;
  }
  const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
  const candCheck = await tryValidateWindowTable(adapter, schemaTableCandidate);
  if (candCheck === undefined) {
    return undefined;
  }
  input.table = schemaTableCandidate;
  input.orderBy = splitTbl.column;
  return candCheck;
};

const tryRecoverDottedRecombinedNtile = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  splitTbl: { table: string; column: string },
): Promise<NtileTableCheck | undefined> => {
  if (
    input.partitionBy === undefined ||
    !NTILE_IDENT_RE.test(unquoteIdentifier(splitTbl.table))
  ) {
    return undefined;
  }
  const match = await findFirstValidNtileCandidate(adapter, [
    {
      table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`,
      orderBy: input.partitionBy,
    },
    {
      table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.partitionBy.trim())}`)}`,
      orderBy: input.orderBy,
    },
  ]);
  if (match === undefined) {
    return undefined;
  }
  input.table = match.candidate.table;
  input.orderBy = match.candidate.orderBy;
  Reflect.deleteProperty(input, "partitionBy");
  return match.check;
};

const tryRecoverDottedPartitionFromCol = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  splitTbl: { table: string; column: string },
): Promise<NtileTableCheck | undefined> => {
  if (
    input.partitionBy !== undefined ||
    /^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.table))
  ) {
    return undefined;
  }
  const tblFromCol = await tryValidateWindowTable(adapter, splitTbl.column);
  if (tblFromCol === undefined) {
    return undefined;
  }
  try {
    await validatePartitionByColumns(adapter, splitTbl.column, splitTbl.table);
    input.partitionBy = splitTbl.table;
    input.table = splitTbl.column;
    return tblFromCol;
  } catch {
    return undefined;
  }
};

const resolveNtileSplitOrderColumn = async (
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
  resolvedTable: string,
  splitColumn: string,
): Promise<void> => {
  try {
    await validateOrderByColumns(adapter, resolvedTable, splitColumn);
    input.partitionBy ??= input.orderBy;
    input.orderBy = splitColumn;
    return;
  } catch {
    const combinedDottedOrder = `${unquoteIdentifier(splitColumn)}.${unquoteIdentifier(input.orderBy.trim())}`;
    try {
      await validateOrderByColumns(adapter, resolvedTable, combinedDottedOrder);
      input.orderBy = combinedDottedOrder;
    } catch {
      input.partitionBy ??= input.orderBy;
      input.orderBy = splitColumn;
    }
  }
};

/** Recover dotted `table` expressions for `sqlite_window_ntile`. */
export async function tryRecoverDottedNtileTable(
  adapter: NativeSqliteAdapter,
  input: WindowNtileInput,
): Promise<NtileTableCheck | undefined> {
  const swappedRes = await tryResolveNativeWindowDottedSwappedOrSchemaCol(
    adapter,
    input.table,
    input.orderBy,
  );
  if (swappedRes) {
    input.table = swappedRes.resolvedTable;
    if (swappedRes.swappedCol !== undefined) {
      input.orderBy = swappedRes.swappedCol;
    }
    return swappedRes.tableCheck;
  }
  const splitTbl =
    splitDottedTableColumn(input.table) ??
    splitDottedTableColumn(unquoteIdentifier(input.table));
  if (splitTbl === null) {
    return undefined;
  }
  const splitOrderCheck = await tryRecoverDottedSplitOrder(
    adapter,
    input,
    splitTbl,
  );
  if (splitOrderCheck !== undefined) {
    return splitOrderCheck;
  }
  const recombinedCheck = await tryRecoverDottedRecombinedNtile(
    adapter,
    input,
    splitTbl,
  );
  if (recombinedCheck !== undefined) {
    return recombinedCheck;
  }
  const partColCheck = await tryRecoverDottedPartitionFromCol(
    adapter,
    input,
    splitTbl,
  );
  if (partColCheck !== undefined) {
    return partColCheck;
  }
  const splitRes = await resolveNativeWindowSplitTableOrSwapped(
    adapter,
    splitTbl.table,
  );
  if (splitRes === undefined) {
    return undefined;
  }
  await resolveNtileSplitOrderColumn(
    adapter,
    input,
    splitRes.resolvedTable,
    splitTbl.column,
  );
  input.table = splitRes.resolvedTable;
  return splitRes.tableCheck;
}
