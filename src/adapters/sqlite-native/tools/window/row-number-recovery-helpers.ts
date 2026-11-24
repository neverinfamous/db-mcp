/**
 * Extracted candidate resolution and dotted-table helpers for Native SQLite
 * `sqlite_window_row_number` Code Mode recovery.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import { validateWindowTableExists } from "./helpers.js";

export const ROW_NUM_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface RowNumberTableCheck {
  schema?: string;
  table: string;
}

/** Sequentially test candidate table names and return the first valid table. */
export const findFirstRowNumberCandidate = async <T extends { table: string }>(
  adapter: NativeSqliteAdapter,
  candidates: readonly T[],
): Promise<{ candidate: T; tableCheck: RowNumberTableCheck } | undefined> =>
  candidates.reduce<
    Promise<{ candidate: T; tableCheck: RowNumberTableCheck } | undefined>
  >(async (accPromise, cand) => {
    const prev = await accPromise;
    if (prev !== undefined) {
      return prev;
    }
    try {
      const tableCheck = await validateWindowTableExists(adapter, cand.table);
      return { candidate: cand, tableCheck };
    } catch {
      return undefined;
    }
  }, Promise.resolve(undefined));

/** Recover dotted `table` expressions in `sqlite_window_row_number`. */
export const recoverDottedRowNumberTable = async (
  adapter: NativeSqliteAdapter,
  effectiveTable: string,
  effectiveOrderBy: string,
  effectivePartitionBy: string | undefined,
  err: unknown,
): Promise<{
  effectiveTable: string;
  effectiveOrderBy: string;
  effectivePartitionBy: string | undefined;
  tableCheck: RowNumberTableCheck;
}> => {
  const splitTbl =
    splitDottedTableColumn(effectiveTable) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveTable));
  const cleanOrderSchema = unquoteIdentifier(effectiveOrderBy.trim());
  if (
    splitTbl !== null &&
    effectivePartitionBy === undefined &&
    ROW_NUM_IDENT_RE.test(cleanOrderSchema)
  ) {
    const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
    try {
      const tableCheck = await validateWindowTableExists(
        adapter,
        schemaTableCandidate,
      );
      return {
        effectiveTable: schemaTableCandidate,
        effectiveOrderBy: splitTbl.column,
        effectivePartitionBy,
        tableCheck,
      };
    } catch {
      // fall through
    }
  }
  const parsedFailed = parseTableReference(effectiveTable);
  if (
    parsedFailed.schema !== undefined &&
    parsedFailed.schema !== "" &&
    ROW_NUM_IDENT_RE.test(parsedFailed.table)
  ) {
    const swappedTablePart = ROW_NUM_IDENT_RE.test(parsedFailed.schema)
      ? parsedFailed.schema
      : quoteSingleIdentifier(parsedFailed.schema);
    const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
    try {
      const tableCheck = await validateWindowTableExists(
        adapter,
        swappedSchemaTable,
      );
      return {
        effectiveTable: swappedSchemaTable,
        effectiveOrderBy,
        effectivePartitionBy,
        tableCheck,
      };
    } catch {
      throw err;
    }
  }
  throw err;
};

/** Recover swapped `(schema, table, orderBy, partitionBy)` forms. */
export const recoverRowNumberPartitionSwap = async (
  adapter: NativeSqliteAdapter,
  cleanSchemaCandidate: string,
  effectiveTable: string,
  effectiveOrderBy: string,
  effectivePartitionBy: string,
  err: unknown,
): Promise<{
  effectiveTable: string;
  effectiveOrderBy: string;
  effectivePartitionBy: string | undefined;
  tableCheck: RowNumberTableCheck;
}> => {
  const rawPartition = effectivePartitionBy;
  const match = await findFirstRowNumberCandidate(adapter, [
    {
      table: `${cleanSchemaCandidate}.${rawPartition.trim()}`,
      orderBy: effectiveOrderBy,
    },
    {
      table: `${cleanSchemaCandidate}.${effectiveOrderBy.trim()}`,
      orderBy: rawPartition,
    },
    {
      table: `${unquoteIdentifier(rawPartition.trim())}.${effectiveTable.trim()}`,
      orderBy: effectiveOrderBy,
    },
  ]);
  if (match === undefined) {
    throw err;
  }
  return {
    effectiveTable: match.candidate.table,
    effectiveOrderBy: match.candidate.orderBy,
    effectivePartitionBy: undefined,
    tableCheck: match.tableCheck,
  };
};

/** Recover dotted `orderBy` expressions when `table` holds an unqualified schema. */
export const tryRecoverRowNumberOrderSplit = async (
  adapter: NativeSqliteAdapter,
  cleanSchemaCandidate: string,
  effectiveTable: string,
  effectiveOrderBy: string,
  effectivePartitionBy: string | undefined,
): Promise<
  | {
      effectiveTable: string;
      effectiveOrderBy: string;
      effectivePartitionBy: string | undefined;
      tableCheck: RowNumberTableCheck;
    }
  | undefined
> => {
  const splitOrder =
    splitDottedTableColumn(effectiveOrderBy) ??
    splitDottedTableColumn(unquoteIdentifier(effectiveOrderBy));
  if (splitOrder === null) {
    return undefined;
  }
  const match = await findFirstRowNumberCandidate(adapter, [
    { table: `${cleanSchemaCandidate}.${splitOrder.table}` },
    { table: `${unquoteIdentifier(splitOrder.table)}.${effectiveTable.trim()}` },
  ]);
  if (match === undefined) {
    return undefined;
  }
  return {
    effectiveTable: match.candidate.table,
    effectiveOrderBy: splitOrder.column,
    effectivePartitionBy,
    tableCheck: match.tableCheck,
  };
};
