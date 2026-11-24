/**
 * Extracted helpers for Native SQLite `sqlite_window_lag_lead` Code Mode
 * recovery and candidate preparation.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import type { WindowLagLeadInput } from "../../../sqlite/schemas/stats/window-lag-lead.js";
import { splitRowNumberDottedRef } from "../../../sqlite/schemas/stats/window-row-number.js";
import { resolveDottedWithOptionalSchema } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
} from "./helpers.js";

export interface LagLeadTableCheck {
  schema?: string;
  table: string;
}

export const LAG_LEAD_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;
const QUOTED_SEGMENT_RE =
  /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g;
const ORDER_TOKEN_RE = /\S+\s+(?:asc|desc|nulls)\b/i;

/** Sequentially probe candidate table identifiers and return the first valid match. */
export async function findFirstValidWindowTable(
  adapter: NativeSqliteAdapter,
  candidates: readonly string[],
): Promise<{ table: string; check: LagLeadTableCheck } | undefined> {
  return candidates.reduce<
    Promise<{ table: string; check: LagLeadTableCheck } | undefined>
  >(async (accPromise, cand) => {
    const prev = await accPromise;
    if (prev !== undefined) {
      return prev;
    }
    const check = await tryValidateWindowTable(adapter, cand);
    return check ? { table: cand, check } : undefined;
  }, Promise.resolve(undefined));
}

const splitRefWithDb = async (
  adapter: NativeSqliteAdapter,
  schemaArg: unknown,
  rawVal: string,
): Promise<{ table: string; column: string } | null> => {
  const dbSplit = await resolveDottedWithOptionalSchema(
    asSqliteAdapter(adapter),
    rawVal.trim(),
    schemaArg,
  );
  return dbSplit ?? splitRowNumberDottedRef(rawVal);
};

const splitOrderRefWithDb = async (
  adapter: NativeSqliteAdapter,
  schemaArg: unknown,
  rawVal: string,
): Promise<{ table: string; column: string } | null> => {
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
  );
  if (dbSplit !== null) {
    return {
      table: dbSplit.table,
      column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
    };
  }
  return splitRowNumberDottedRef(rawVal);
};

/** Resolve dotted pre-split table/column/orderBy references in Code Mode records. */
export async function resolveLagLeadPreSplitRefs(
  adapter: NativeSqliteAdapter,
  rec: Record<string, unknown>,
): Promise<{
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
}> {
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  const isTableUnset = isUnsetIdent(rec["table"]);
  const isColumnUnset = isUnsetIdent(rec["column"]);
  const isOrderUnset = isUnsetIdent(rec["orderBy"]);

  if (typeof rec["table"] === "string" && isColumnUnset) {
    const split = await splitRefWithDb(adapter, rec["schema"], rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "column";
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isTableUnset) {
    const split = await splitRefWithDb(adapter, rec["schema"], rec["column"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    !isColumnUnset &&
    isOrderUnset
  ) {
    const split = await splitRefWithDb(adapter, rec["schema"], rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "orderBy";
      rec["table"] = split.table;
      rec["orderBy"] = rec["column"];
      rec["column"] = split.column;
    }
  }

  if (
    typeof rec["orderBy"] === "string" &&
    !rec["orderBy"].includes(",") &&
    isUnsetIdent(rec["table"])
  ) {
    const split = await splitOrderRefWithDb(
      adapter,
      rec["schema"],
      rec["orderBy"],
    );
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  return { unsplitTableCandidate, unsplitMissingField };
}

/** Recover dotted `table` references via swapped schema.col or split forms. */
export async function tryRecoverDottedLagLeadTable(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  rawSelectColumnsWasSingleString: boolean,
  applySchemaShift: (
    adapter: NativeSqliteAdapter,
    input: WindowLagLeadInput,
    resolvedTableRef: string,
    rawSelectColumnsWasSingleString: boolean,
  ) => Promise<void>,
): Promise<LagLeadTableCheck | undefined> {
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
  const splitTbl =
    splitDottedTableColumn(input.table) ??
    splitDottedTableColumn(unquoteIdentifier(input.table));
  if (splitTbl === null) {
    return undefined;
  }
  const cleanColSchema = unquoteIdentifier(input.column.trim());
  if (input.partitionBy === undefined && LAG_LEAD_IDENT_RE.test(cleanColSchema)) {
    const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
    const candCheck = await tryValidateWindowTable(adapter, schemaTableCandidate);
    if (candCheck) {
      input.table = schemaTableCandidate;
      input.column = splitTbl.column;
      return candCheck;
    }
  }
  if (
    input.partitionBy !== undefined &&
    LAG_LEAD_IDENT_RE.test(unquoteIdentifier(splitTbl.table))
  ) {
    const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.column.trim())}`)}`;
    const recombinedCheck = await tryValidateWindowTable(
      adapter,
      recombinedTable,
    );
    if (recombinedCheck) {
      await applySchemaShift(
        adapter,
        input,
        recombinedTable,
        rawSelectColumnsWasSingleString,
      );
      return recombinedCheck;
    }
  }
  const splitRes = await resolveNativeWindowSplitTableOrSwapped(
    adapter,
    splitTbl.table,
  );
  if (splitRes === undefined) {
    return undefined;
  }
  const maskedOrder = input.orderBy.trim().replace(QUOTED_SEGMENT_RE, "col");
  if (ORDER_TOKEN_RE.test(maskedOrder)) {
    input.partitionBy ??= input.column;
  } else {
    input.partitionBy ??= input.orderBy;
    input.orderBy = input.column;
  }
  input.column = splitTbl.column;
  input.table = splitRes.resolvedTable;
  return splitRes.tableCheck;
}
