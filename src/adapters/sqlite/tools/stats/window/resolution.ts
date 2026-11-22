import {
  validateTableExists,
  splitDottedTableColumn,
} from "../helpers.js";
import { resolveDottedWithOptionalSchema } from "../basic-count-target.js";
import { sanitizeOrderByExpr, sanitizePartitionBy } from "./helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../../utils/zod-helpers.js";
import { preprocessWindowNtileDirectBase } from "../../../schemas/stats/window-ntile-direct-preprocess.js";
import {
  WindowNtileValidationSchema,
  type WindowNtileInput,
} from "../../../schemas/stats/window-ntile.js";
import { preprocessWindowRankDirectBase } from "../../../schemas/stats/window-rank-direct-preprocess.js";
import {
  WindowRankValidationSchema,
  type WindowRankInput,
} from "../../../schemas/stats/window-rank.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function resolveDirectOrderOnlyCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  preprocessBase: (raw: unknown) => unknown,
): Promise<unknown> {
  let candidateParams: unknown = params;
  const directPre = preprocessBase(params);

  if (
    isRecord(directPre) &&
    directPre["table"] === undefined &&
    typeof directPre["orderBy"] === "string" &&
    directPre["orderBy"].includes(".") &&
    !directPre["orderBy"].includes(",") &&
    !isBlankIdentifierValue(directPre["orderBy"])
  ) {
    const trimmed = directPre["orderBy"].trim();
    const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    const split = await resolveDottedWithOptionalSchema(
      adapter,
      baseRef,
      schemaHint,
      false,
    );
    if (split !== null) {
      candidateParams = {
        ...directPre,
        table: split.table,
        orderBy: modSuffix ? `${split.column} ${modSuffix}` : split.column,
      };
    }
  }

  return candidateParams;
}

/**
 * Resolve omitted-`table` dotted `orderBy` references for Direct MCP
 * `sqlite_window_rank` / `sqlite_stats_windowRank` after alias normalization
 * without overwriting blank canonical overrides.
 */
export async function prepareDirectStatsRankCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowRankInput> {
  const candidateParams = await resolveDirectOrderOnlyCandidate(
    adapter,
    params,
    preprocessWindowRankDirectBase,
  );
  return WindowRankValidationSchema.parse(candidateParams);
}

/**
 * Resolve omitted-`table` dotted `orderBy` references for Direct MCP
 * `sqlite_window_ntile` / `sqlite_stats_windowNtile` after alias normalization
 * without overwriting blank canonical overrides.
 */
export async function prepareDirectStatsNtileCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowNtileInput> {
  const candidateParams = await resolveDirectOrderOnlyCandidate(
    adapter,
    params,
    preprocessWindowNtileDirectBase,
  );
  return WindowNtileValidationSchema.parse(candidateParams);
}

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

export async function tryValidateTable(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, candidate);
  } catch {
    return undefined;
  }
}

export async function resolveFirstExistingTable(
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
    orderByExpr = await sanitizeOrderByExpr(
      input.orderBy,
      tableCheck.table,
      adapter,
      input.table,
      isCodeMode,
    );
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
      orderByExpr = await sanitizeOrderByExpr(
        input.orderBy,
        tableCheck.table,
        adapter,
        input.table,
        isCodeMode,
      );
    } else {
      throw orderErr;
    }
  }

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
      const canSwapPart = isCodeMode && parseTableReference(input.table).schema === undefined;
      if (canSwapPart && IDENT_RE.test(cleanPartSchema)) {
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
      } else {
        throw partErr;
      }
    }
  }

  return { tableCheck, orderByExpr, partitionExpr };
}
