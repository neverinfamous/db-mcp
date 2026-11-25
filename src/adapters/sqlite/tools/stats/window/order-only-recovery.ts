/**
 * Order-Only Window Clause & Table Recovery Helpers
 */

import { splitDottedTableColumn, validateTableExists } from "../helpers.js";
import { sanitizeOrderByExpr, sanitizePartitionBy } from "./helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import {
  resolveFirstExistingTable,
  resolveSplitTableOrSwapped,
  tryResolveDottedSwappedOrSchemaCol,
  tryValidateTable,
  type OrderOnlyWindowInput,
} from "./resolution.js";

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

async function stepCandidateWithOrderBy(
  adapter: SqliteAdapter,
  candidates: readonly { table: string; orderBy?: string }[],
  index: number,
): Promise<
  | {
      candidate: { table: string; orderBy?: string };
      check: { schema: string; table: string };
    }
  | undefined
> {
  const candidate = candidates[index];
  if (candidate === undefined) return undefined;
  const check = await tryValidateTable(adapter, candidate.table);
  if (check !== undefined) return { candidate, check };
  return stepCandidateWithOrderBy(adapter, candidates, index + 1);
}

async function tryRecoverOrderOnlyPartitionCandidates(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  splitTbl: { table: string; column: string },
): Promise<{ schema: string; table: string } | undefined> {
  if (
    input.partitionBy !== undefined &&
    IDENT_RE.test(unquoteIdentifier(splitTbl.table))
  ) {
    const partitionVal = input.partitionBy;
    const found = await stepCandidateWithOrderBy(
      adapter,
      [
        {
          table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`,
          orderBy: partitionVal,
        },
        {
          table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(partitionVal.trim())}`)}`,
          orderBy: input.orderBy,
        },
      ],
      0,
    );
    if (found) {
      input.table = found.candidate.table;
      if (found.candidate.orderBy !== undefined) {
        input.orderBy = found.candidate.orderBy;
      }
      input.partitionBy = undefined;
      return found.check;
    }
  }

  if (
    input.partitionBy === undefined &&
    !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.table))
  ) {
    const tblFromCol = await tryValidateTable(adapter, splitTbl.column);
    if (tblFromCol) {
      try {
        await sanitizePartitionBy(
          splitTbl.table,
          tblFromCol.table,
          adapter,
          splitTbl.column,
        );
        input.partitionBy = splitTbl.table;
        input.table = splitTbl.column;
        return tblFromCol;
      } catch {
        /* ignore */
      }
    }
  }
  return undefined;
}

async function recoverOrderOnlySplitTable(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
): Promise<{ schema: string; table: string } | undefined> {
  const splitTbl =
    splitDottedTableColumn(input.table) ??
    splitDottedTableColumn(unquoteIdentifier(input.table));
  if (splitTbl === null) return undefined;

  const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
  if (input.partitionBy === undefined && IDENT_RE.test(cleanOrderSchema)) {
    const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
    const candCheck = await tryValidateTable(adapter, schemaTableCandidate);
    if (candCheck) {
      input.table = schemaTableCandidate;
      input.orderBy = splitTbl.column;
      return candCheck;
    }
  }

  const partCheck = await tryRecoverOrderOnlyPartitionCandidates(
    adapter,
    input,
    splitTbl,
  );
  if (partCheck) return partCheck;

  const splitRes = await resolveSplitTableOrSwapped(adapter, splitTbl.table);
  if (splitRes !== undefined) {
    try {
      await sanitizeOrderByExpr(
        splitTbl.column,
        splitRes.tableCheck.table,
        adapter,
        splitRes.resolvedTable,
      );
      input.partitionBy ??= input.orderBy;
      input.orderBy = splitTbl.column;
    } catch {
      const combinedDottedOrder = `${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`;
      try {
        await sanitizeOrderByExpr(
          combinedDottedOrder,
          splitRes.tableCheck.table,
          adapter,
          splitRes.resolvedTable,
        );
        input.orderBy = combinedDottedOrder;
      } catch {
        input.partitionBy ??= input.orderBy;
        input.orderBy = splitTbl.column;
      }
    }
    input.table = splitRes.resolvedTable;
    return splitRes.tableCheck;
  }
  return undefined;
}

async function recoverOrderOnlyByPartitionCandidates(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  cleanSchemaCandidate: string,
): Promise<{ schema: string; table: string } | undefined> {
  if (input.partitionBy === undefined || input.partitionBy.trim() === "") {
    return undefined;
  }
  const rawPartition = input.partitionBy;
  const cleanPartSchema = unquoteIdentifier(rawPartition.trim());
  const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
  const candidates: { table: string; orderBy?: string }[] = [
    ...(IDENT_RE.test(cleanSchemaCandidate)
      ? [
          { table: `${cleanSchemaCandidate}.${rawPartition.trim()}` },
          {
            table: `${cleanSchemaCandidate}.${input.orderBy.trim()}`,
            orderBy: rawPartition,
          },
        ]
      : []),
    ...(IDENT_RE.test(cleanPartSchema)
      ? [{ table: `${cleanPartSchema}.${input.table.trim()}` }]
      : []),
    ...(IDENT_RE.test(cleanOrderSchema)
      ? [
          {
            table: `${cleanOrderSchema}.${input.table.trim()}`,
            orderBy: rawPartition,
          },
        ]
      : []),
  ];
  const found = await stepCandidateWithOrderBy(adapter, candidates, 0);
  if (!found) return undefined;
  input.table = found.candidate.table;
  if (found.candidate.orderBy !== undefined) {
    input.orderBy = found.candidate.orderBy;
  }
  input.partitionBy = undefined;
  return found.check;
}

async function recoverOrderOnlyTableLookup(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<{ schema: string; table: string }> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "orderBy: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (input.table.includes(".")) {
    const swappedRes = await tryResolveDottedSwappedOrSchemaCol(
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
    const splitCheck = await recoverOrderOnlySplitTable(adapter, input);
    if (splitCheck) return splitCheck;
  }

  const partitionCheck = await recoverOrderOnlyByPartitionCandidates(
    adapter,
    input,
    cleanSchemaCandidate,
  );
  if (partitionCheck) return partitionCheck;

  if (IDENT_RE.test(cleanSchemaCandidate) && input.orderBy.includes(".")) {
    const splitOrder =
      splitDottedTableColumn(input.orderBy) ??
      splitDottedTableColumn(unquoteIdentifier(input.orderBy));
    if (splitOrder !== null) {
      const found = await resolveFirstExistingTable(adapter, [
        `${cleanSchemaCandidate}.${splitOrder.table}`,
        `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`,
      ]);
      if (found) {
        input.table = found.resolvedTable;
        input.orderBy = splitOrder.column;
        return found.tableCheck;
      }
    }
  }
  throw err;
}

async function resolveOrderByWithSwap(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  initialTableCheck: { schema: string; table: string },
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  orderByExpr: string;
}> {
  let tableCheck = initialTableCheck;
  try {
    const orderByExpr = await sanitizeOrderByExpr(
      input.orderBy,
      tableCheck.table,
      adapter,
      input.table,
      isCodeMode,
    );
    return { tableCheck, orderByExpr };
  } catch (orderErr: unknown) {
    const canSwapOrder =
      isCodeMode && parseTableReference(input.table).schema === undefined;
    if (
      !canSwapOrder ||
      input.partitionBy === undefined ||
      input.partitionBy.trim() === ""
    ) {
      throw orderErr;
    }
    const rawPart = input.partitionBy;
    const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
    const cleanTableSchema = unquoteIdentifier(input.table.trim());
    const found = await resolveFirstExistingTable(adapter, [
      ...(IDENT_RE.test(cleanOrderSchema)
        ? [`${cleanOrderSchema}.${input.table.trim()}`]
        : []),
      ...(IDENT_RE.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.orderBy.trim()}`]
        : []),
    ]);
    if (!found) throw orderErr;
    tableCheck = found.tableCheck;
    input.table = found.resolvedTable;
    input.orderBy = rawPart;
    input.partitionBy = undefined;
    const orderByExpr = await sanitizeOrderByExpr(
      input.orderBy,
      tableCheck.table,
      adapter,
      input.table,
      isCodeMode,
    );
    return { tableCheck, orderByExpr };
  }
}

/**
 * Shared table/orderBy/partitionBy resolution and attached-schema positional shift
 * recovery for order-only window functions (rank, row_number, ntile).
 */
export async function resolveOrderOnlyWindowClauses(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode = false,
): Promise<{
  tableCheck: { schema: string; table: string };
  orderByExpr: string;
  partitionExpr: string;
}> {
  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, input.table, isCodeMode);
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    tableCheck = await recoverOrderOnlyTableLookup(
      adapter,
      input,
      unsplitTableCandidate,
      err,
    );
  }

  const orderResolved = await resolveOrderByWithSwap(
    adapter,
    input,
    tableCheck,
    isCodeMode,
  );
  tableCheck = orderResolved.tableCheck;
  let orderByExpr = orderResolved.orderByExpr;

  let partitionExpr = "";
  if (input.partitionBy) {
    try {
      partitionExpr = await sanitizePartitionBy(
        input.partitionBy,
        tableCheck.table,
        adapter,
        input.table,
        isCodeMode,
      );
    } catch (partErr: unknown) {
      const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
      const canSwapPart =
        isCodeMode && parseTableReference(input.table).schema === undefined;
      if (!canSwapPart || !IDENT_RE.test(cleanPartSchema)) {
        throw partErr;
      }
      const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
      const check = await tryValidateTable(adapter, swappedFromPartition);
      if (!check) throw partErr;
      tableCheck = check;
      input.table = swappedFromPartition;
      input.partitionBy = undefined;
      orderByExpr = await sanitizeOrderByExpr(
        input.orderBy,
        tableCheck.table,
        adapter,
        input.table,
        isCodeMode,
      );
    }
  }

  return { tableCheck, orderByExpr, partitionExpr };
}
