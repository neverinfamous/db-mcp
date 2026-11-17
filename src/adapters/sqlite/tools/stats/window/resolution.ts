import {
  validateTableExists,
  validateColumnExists,
  validateNumericColumn,
  splitDottedTableColumn,
} from "../helpers.js";
import { sanitizeOrderByExpr, sanitizePartitionBy } from "./helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";

export interface OrderOnlyWindowInput {
  table: string;
  orderBy: string;
  partitionBy?: string | undefined;
}

export interface ValueColumnWindowInput {
  table: string;
  column: string;
  orderBy: string;
  partitionBy?: string | undefined;
  selectColumns?: string[] | undefined;
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

async function tryValidateTable(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, candidate);
  } catch {
    return undefined;
  }
}

async function resolveFirstExistingTable(
  adapter: SqliteAdapter,
  candidates: string[],
): Promise<{ resolvedTable: string; tableCheck: { schema: string; table: string } } | undefined> {
  for (const cand of candidates) {
    const check = await tryValidateTable(adapter, cand);
    if (check) return { resolvedTable: cand, tableCheck: check };
  }
  return undefined;
}

export async function resolveSplitTableOrSwapped(
  adapter: SqliteAdapter,
  tableRef: string,
): Promise<{ resolvedTable: string; tableCheck: { schema: string; table: string } } | undefined> {
  const direct = await tryValidateTable(adapter, tableRef);
  if (direct) return { resolvedTable: tableRef, tableCheck: direct };
  if (tableRef.includes(".")) {
    const parsedSub = parseTableReference(tableRef);
    if (parsedSub.schema !== undefined && parsedSub.schema !== "" && IDENT_RE.test(parsedSub.table)) {
      const swappedSubPart = IDENT_RE.test(parsedSub.schema) ? parsedSub.schema : quoteSingleIdentifier(parsedSub.schema);
      const swappedSub = `${parsedSub.table}.${swappedSubPart}`;
      const swappedCheck = await tryValidateTable(adapter, swappedSub);
      if (swappedCheck) return { resolvedTable: swappedSub, tableCheck: swappedCheck };
    }
  }
  return undefined;
}

export async function tryResolveDottedSwappedOrSchemaCol(
  adapter: SqliteAdapter,
  rawTable: string,
  otherCol: string,
): Promise<{ tableCheck: { schema: string; table: string }; resolvedTable: string; swappedCol?: string } | undefined> {
  const parsedFailed = parseTableReference(rawTable);
  if (parsedFailed.schema === undefined || parsedFailed.schema === "" || !IDENT_RE.test(parsedFailed.table)) {
    return undefined;
  }
  const swappedTablePart = IDENT_RE.test(parsedFailed.schema) ? parsedFailed.schema : quoteSingleIdentifier(parsedFailed.schema);
  const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
  const swappedCheck = await tryValidateTable(adapter, swappedSchemaTable);
  if (swappedCheck) return { tableCheck: swappedCheck, resolvedTable: swappedSchemaTable };
  const cleanOtherSchema = unquoteIdentifier(otherCol.trim());
  if (IDENT_RE.test(cleanOtherSchema)) {
    const otherSchemaTable = `${cleanOtherSchema}.${swappedTablePart}`;
    const otherCheck = await tryValidateTable(adapter, otherSchemaTable);
    if (otherCheck) return { tableCheck: otherCheck, resolvedTable: otherSchemaTable, swappedCol: parsedFailed.table };
  }
  return undefined;
}

export function hasOrderModifier(expr: string): boolean {
  const trimmed = expr.trim();
  if (/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(trimmed)) {
    return false;
  }
  const masked = trimmed.replace(/"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g, "col");
  return /\S+\s+(?:asc|desc|nulls)\b/i.test(masked);
}

/**
 * Shared table/orderBy/partitionBy resolution and attached-schema positional shift
 * recovery for order-only window functions (rank, row_number, ntile).
 */
export async function resolveOrderOnlyWindowClauses(
  adapter: SqliteAdapter,
  input: OrderOnlyWindowInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode = true,
): Promise<{
  tableCheck: { schema: string; table: string };
  orderByExpr: string;
  partitionExpr: string;
}> {
  let tableCheck: { schema: string; table: string } | undefined;
  try {
    tableCheck = await validateTableExists(adapter, input.table, isCodeMode);
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    if (
      unsplitTableCandidate !== undefined &&
      (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
    ) {
      throw new ValidationError("orderBy: Invalid input: expected string, received undefined", "VALIDATION_ERROR");
    }
    const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
    if (input.table.includes(".")) {
      let resolvedDotted = false;
      const swappedRes = await tryResolveDottedSwappedOrSchemaCol(adapter, input.table, input.orderBy);
      if (swappedRes) {
        tableCheck = swappedRes.tableCheck;
        input.table = swappedRes.resolvedTable;
        if (swappedRes.swappedCol !== undefined) input.orderBy = swappedRes.swappedCol;
        resolvedDotted = true;
      }
      if (!resolvedDotted) {
        const splitTbl =
          splitDottedTableColumn(input.table) ??
          splitDottedTableColumn(unquoteIdentifier(input.table));
        if (splitTbl !== null) {
          const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
          if (input.partitionBy === undefined && IDENT_RE.test(cleanOrderSchema)) {
            const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
            const candCheck = await tryValidateTable(adapter, schemaTableCandidate);
            if (candCheck) {
              tableCheck = candCheck;
              input.table = schemaTableCandidate;
              input.orderBy = splitTbl.column;
              resolvedDotted = true;
            }
          }
          if (!resolvedDotted && input.partitionBy !== undefined && IDENT_RE.test(unquoteIdentifier(splitTbl.table))) {
            for (const cand of [
              {
                table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`,
                orderBy: input.partitionBy,
              },
              {
                table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.partitionBy.trim())}`)}`,
                orderBy: input.orderBy,
              },
            ]) {
              const check = await tryValidateTable(adapter, cand.table);
              if (check) {
                tableCheck = check;
                input.table = cand.table;
                input.orderBy = cand.orderBy;
                input.partitionBy = undefined;
                resolvedDotted = true;
                break;
              }
            }
          }
          if (
            !resolvedDotted &&
            input.partitionBy === undefined &&
            !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.table))
          ) {
            const tblFromCol = await tryValidateTable(adapter, splitTbl.column);
            if (tblFromCol) {
              try {
                await sanitizePartitionBy(splitTbl.table, tblFromCol.table, adapter, splitTbl.column);
                tableCheck = tblFromCol;
                input.partitionBy = splitTbl.table;
                input.table = splitTbl.column;
                resolvedDotted = true;
              } catch { /* ignore */ }
            }
          }
          if (!resolvedDotted) {
            const splitRes = await resolveSplitTableOrSwapped(adapter, splitTbl.table);
            if (splitRes !== undefined) {
              tableCheck = splitRes.tableCheck;
              try {
                await sanitizeOrderByExpr(splitTbl.column, splitRes.tableCheck.table, adapter, splitRes.resolvedTable);
                input.partitionBy ??= input.orderBy;
                input.orderBy = splitTbl.column;
              } catch {
                const combinedDottedOrder = `${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`;
                try {
                  await sanitizeOrderByExpr(combinedDottedOrder, splitRes.tableCheck.table, adapter, splitRes.resolvedTable);
                  input.orderBy = combinedDottedOrder;
                } catch {
                  input.partitionBy ??= input.orderBy;
                  input.orderBy = splitTbl.column;
                }
              }
              input.table = splitRes.resolvedTable;
            }
          }
        }
      }
    }
    if (tableCheck === undefined && input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
      const rawPartition = input.partitionBy;
      const cleanPartSchema = unquoteIdentifier(rawPartition.trim());
      const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
      const candidates: { table: string; orderBy?: string }[] = [
        ...(IDENT_RE.test(cleanSchemaCandidate)
          ? [
              { table: `${cleanSchemaCandidate}.${rawPartition.trim()}` },
              { table: `${cleanSchemaCandidate}.${input.orderBy.trim()}`, orderBy: rawPartition },
            ]
          : []),
        ...(IDENT_RE.test(cleanPartSchema) ? [{ table: `${cleanPartSchema}.${input.table.trim()}` }] : []),
        ...(IDENT_RE.test(cleanOrderSchema)
          ? [{ table: `${cleanOrderSchema}.${input.table.trim()}`, orderBy: rawPartition }]
          : []),
      ];
      for (const cand of candidates) {
        const check = await tryValidateTable(adapter, cand.table);
        if (check) {
          tableCheck = check;
          input.table = cand.table;
          if (cand.orderBy !== undefined) input.orderBy = cand.orderBy;
          input.partitionBy = undefined;
          break;
        }
      }
    }
    if (tableCheck === undefined && IDENT_RE.test(cleanSchemaCandidate) && input.orderBy.includes(".")) {
      const splitOrder =
        splitDottedTableColumn(input.orderBy) ??
        splitDottedTableColumn(unquoteIdentifier(input.orderBy));
      if (splitOrder !== null) {
        const found = await resolveFirstExistingTable(adapter, [
          `${cleanSchemaCandidate}.${splitOrder.table}`,
          `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`,
        ]);
        if (found) {
          tableCheck = found.tableCheck;
          input.table = found.resolvedTable;
          input.orderBy = splitOrder.column;
        }
      }
    }
    if (!tableCheck) {
      throw err;
    }
  }

  let orderByExpr: string;
  try {
    orderByExpr = await sanitizeOrderByExpr(input.orderBy, tableCheck.table, adapter, input.table);
  } catch (orderErr: unknown) {
    const canSwapOrder = isCodeMode && parseTableReference(input.table).schema === undefined;
    if (canSwapOrder && input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
      const rawPart = input.partitionBy;
      const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
      const cleanTableSchema = unquoteIdentifier(input.table.trim());
      const found = await resolveFirstExistingTable(adapter, [
        ...(IDENT_RE.test(cleanOrderSchema) ? [`${cleanOrderSchema}.${input.table.trim()}`] : []),
        ...(IDENT_RE.test(cleanTableSchema) ? [`${cleanTableSchema}.${input.orderBy.trim()}`] : []),
      ]);
      if (!found) throw orderErr;
      tableCheck = found.tableCheck;
      input.table = found.resolvedTable;
      input.orderBy = rawPart;
      input.partitionBy = undefined;
      orderByExpr = await sanitizeOrderByExpr(input.orderBy, tableCheck.table, adapter, input.table);
    } else {
      throw orderErr;
    }
  }

  let partitionExpr = "";
  if (input.partitionBy) {
    try {
      partitionExpr = await sanitizePartitionBy(input.partitionBy, tableCheck.table, adapter, input.table);
    } catch (partErr: unknown) {
      const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
      const canSwapPart = isCodeMode && parseTableReference(input.table).schema === undefined;
      if (canSwapPart && IDENT_RE.test(cleanPartSchema)) {
        const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
        const check = await tryValidateTable(adapter, swappedFromPartition);
        if (!check) throw partErr;
        tableCheck = check;
        input.table = swappedFromPartition;
        input.partitionBy = undefined;
        orderByExpr = await sanitizeOrderByExpr(input.orderBy, tableCheck.table, adapter, input.table);
      } else {
        throw partErr;
      }
    }
  }

  return { tableCheck, orderByExpr, partitionExpr };
}

/**
 * Shared table/column/orderBy/partitionBy positional shift & attached-schema
 * recovery for value-column numeric window functions (running_total, moving_avg).
 */
export async function resolveValueColumnWindowTarget(
  adapter: SqliteAdapter,
  input: ValueColumnWindowInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  const applyValueColumnSchemaShift = async (resolvedTableRef: string): Promise<void> => {
    const orderHasModifier = hasOrderModifier(input.orderBy);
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
        await sanitizePartitionBy(candidatePart, undefined, adapter, input.table);
        input.partitionBy = candidatePart;
        input.selectColumns = undefined;
      } catch {
        // keep selectColumns as-is
      }
    }
  };

  let tableCheck: { schema: string; table: string } | undefined;
  try {
    tableCheck = await validateTableExists(adapter, input.table);
  } catch (err: unknown) {
    if (
      unsplitTableCandidate !== undefined &&
      (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
    ) {
      throw new ValidationError(`${unsplitMissingField}: Invalid input: expected string, received undefined`, "VALIDATION_ERROR");
    }
    const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
    if (input.table.includes(".")) {
      let recovered = false;
      const swappedRes = await tryResolveDottedSwappedOrSchemaCol(adapter, input.table, input.column);
      if (swappedRes) {
        tableCheck = swappedRes.tableCheck;
        input.table = swappedRes.resolvedTable;
        if (swappedRes.swappedCol !== undefined) input.column = swappedRes.swappedCol;
        recovered = true;
      } else {
        const pf = parseTableReference(input.table);
        const tblCheck = pf.schema ? await tryValidateTable(adapter, pf.table) : undefined;
        if (tblCheck) {
          try {
            await validateColumnExists(adapter, pf.table, pf.schema ?? "");
            await sanitizeOrderByExpr(input.column, tblCheck.table, adapter, pf.table);
            tableCheck = tblCheck;
            input.partitionBy ??= input.orderBy;
            input.orderBy = input.column;
            input.column = pf.schema ?? "";
            input.table = pf.table;
            recovered = true;
          } catch { /* ignore */ }
        }
      }
      const splitTblCol =
        splitDottedTableColumn(input.table) ??
        splitDottedTableColumn(unquoteIdentifier(input.table));
      if (!recovered && splitTblCol !== null) {
        const cleanColSchema = unquoteIdentifier(input.column.trim());
        if (input.partitionBy === undefined && IDENT_RE.test(cleanColSchema)) {
          const schemaTableCandidate = `${cleanColSchema}.${splitTblCol.table}`;
          const candCheck = await tryValidateTable(adapter, schemaTableCandidate);
          if (candCheck) {
            tableCheck = candCheck;
            input.table = schemaTableCandidate;
            input.column = splitTblCol.column;
            recovered = true;
          }
        }
        if (!recovered && input.partitionBy !== undefined) {
          const cleanSplitTbl = unquoteIdentifier(splitTblCol.table);
          const found = await resolveFirstExistingTable(adapter, [
            ...(IDENT_RE.test(cleanSplitTbl)
              ? [`${cleanSplitTbl}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTblCol.column)}.${unquoteIdentifier(input.column.trim())}`)}`]
              : []),
            quoteSingleIdentifier(`${unquoteIdentifier(input.table.trim())}.${unquoteIdentifier(input.column.trim())}`),
          ]);
          if (found) {
            tableCheck = found.tableCheck;
            await applyValueColumnSchemaShift(found.resolvedTable);
            recovered = true;
          }
        }
      }
      if (!recovered && splitTblCol !== null && (input.partitionBy === undefined || input.selectColumns === undefined)) {
        const splitRes = await resolveSplitTableOrSwapped(adapter, splitTblCol.table);
        if (splitRes !== undefined) {
          try {
            await validateColumnExists(adapter, splitRes.resolvedTable, splitTblCol.column);
            tableCheck = splitRes.tableCheck;
            if (input.partitionBy !== undefined && input.selectColumns === undefined) {
              const extraSelect = input.partitionBy.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
              if (extraSelect.length > 0) input.selectColumns = extraSelect;
            }
            const colHasModifier = hasOrderModifier(input.column);
            const ordHasModifier = hasOrderModifier(input.orderBy);
            input.table = splitRes.resolvedTable;
            if (!colHasModifier && ordHasModifier) {
              input.partitionBy = input.column;
              input.column = splitTblCol.column;
            } else {
              input.partitionBy = input.orderBy;
              input.orderBy = input.column;
              input.column = splitTblCol.column;
            }
            recovered = true;
          } catch { /* ignore */ }
        }
      }
      if (!recovered) throw err;
    } else if (IDENT_RE.test(cleanSchemaCandidate) && input.column.includes(".")) {
      const splitCol =
        splitDottedTableColumn(input.column) ??
        splitDottedTableColumn(unquoteIdentifier(input.column));
      if (splitCol === null) throw err;
      const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
      tableCheck = await validateTableExists(adapter, candidateTable);
      input.table = candidateTable;
      input.column = splitCol.column;
    } else if (
      IDENT_RE.test(cleanSchemaCandidate) &&
      input.partitionBy !== undefined &&
      input.partitionBy.trim() !== ""
    ) {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const found = await resolveFirstExistingTable(adapter, [
        `${cleanSchemaCandidate}.${input.column.trim()}`,
        ...(IDENT_RE.test(cleanColSchema) ? [`${cleanColSchema}.${input.table.trim()}`] : []),
      ]);
      if (!found) throw err;
      tableCheck = found.tableCheck;
      await applyValueColumnSchemaShift(found.resolvedTable);
    } else {
      throw err;
    }
  }
  tableCheck ??= await validateTableExists(adapter, input.table);
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnExists(adapter, input.table, input.column);
  } catch (colErr: unknown) {
    if (parseTableReference(input.table).schema === undefined && input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
      const cleanColSchema = unquoteIdentifier(input.column.trim());
      const cleanTableSchema = unquoteIdentifier(input.table.trim());
      const found = await resolveFirstExistingTable(adapter, [
        ...(IDENT_RE.test(cleanColSchema) ? [`${cleanColSchema}.${input.table.trim()}`] : []),
        ...(IDENT_RE.test(cleanTableSchema) ? [`${cleanTableSchema}.${input.column.trim()}`] : []),
      ]);
      if (!found) throw colErr;
      tableCheck = found.tableCheck;
      await applyValueColumnSchemaShift(found.resolvedTable);
      resolvedCol = await validateColumnExists(adapter, input.table, input.column);
    } else {
      throw colErr;
    }
  }
  await validateNumericColumn(adapter, input.table, resolvedCol);

  return { tableCheck, resolvedCol };
}
