/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_stats_windowLagLead`.
 */

import {
  splitDottedTableColumn,
  validateColumnExists,
  validateTableExists,
} from "../helpers.js";
import { resolveExplicitStatsSchemaTarget } from "../basic-count-target.js";
import {
  hasOrderModifier,
  resolveFirstExistingTable,
  resolveSplitTableOrSwapped,
  tryResolveDottedSwappedOrSchemaCol,
} from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import type { WindowLagLeadInput } from "../../../schemas/stats/advanced.js";

export { prepareCodeModeStatsLagLeadCandidate } from "./lag-lead-candidate.js";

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

export async function applyStatsLagLeadSchemaShift(
  adapter: SqliteAdapter,
  input: WindowLagLeadInput,
  resolvedTableRef: string,
  rawSelectColumnsWasSingleString: boolean,
): Promise<void> {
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
  if (typeof input.defaultValue === "string") {
    try {
      await validateColumnExists(adapter, input.table, input.defaultValue);
      input.partitionBy = input.defaultValue;
      input.defaultValue = undefined;
    } catch {
      // defaultValue is a literal string fallback, not a partition column
    }
  }
  if (
    input.partitionBy === undefined &&
    rawSelectColumnsWasSingleString &&
    input.selectColumns?.length === 1 &&
    input.selectColumns[0] !== undefined
  ) {
    const candidatePart = input.selectColumns[0];
    try {
      await validateColumnExists(adapter, input.table, candidatePart);
      input.partitionBy = candidatePart;
      input.selectColumns = undefined;
    } catch {
      // keep selectColumns as-is
    }
  }
}

export async function recoverStatsLagLeadExplicitSchemaErr(
  adapter: SqliteAdapter,
  schemaInput: string,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schemaInput,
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

async function recoverDottedLagLeadTable(
  adapter: SqliteAdapter,
  input: WindowLagLeadInput,
  rawSelectColumnsWasSingleString: boolean,
): Promise<{ schema: string; table: string } | undefined> {
  const swappedRes = await tryResolveDottedSwappedOrSchemaCol(
    adapter,
    input.table,
    input.column,
  );
  if (swappedRes) {
    input.table = swappedRes.resolvedTable;
    if (swappedRes.swappedCol !== undefined) {
      input.column = swappedRes.swappedCol;
    }
    return swappedRes.tableCheck;
  }
  const splitTbl =
    splitDottedTableColumn(input.table) ??
    splitDottedTableColumn(unquoteIdentifier(input.table));
  if (splitTbl === null) return undefined;

  const cleanColSchema = unquoteIdentifier(input.column.trim());
  if (input.partitionBy === undefined && IDENT_RE.test(cleanColSchema)) {
    const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
    const candCheck = await tryValidateTable(adapter, schemaTableCandidate);
    if (candCheck) {
      input.table = schemaTableCandidate;
      input.column = splitTbl.column;
      return candCheck;
    }
  }
  if (
    input.partitionBy !== undefined &&
    IDENT_RE.test(unquoteIdentifier(splitTbl.table))
  ) {
    const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.column.trim())}`)}`;
    const recombinedCheck = await tryValidateTable(adapter, recombinedTable);
    if (recombinedCheck) {
      await applyStatsLagLeadSchemaShift(
        adapter,
        input,
        recombinedTable,
        rawSelectColumnsWasSingleString,
      );
      return recombinedCheck;
    }
  }
  const splitRes = await resolveSplitTableOrSwapped(adapter, splitTbl.table);
  if (splitRes !== undefined) {
    if (hasOrderModifier(input.orderBy)) {
      input.partitionBy ??= input.column;
    } else {
      input.partitionBy ??= input.orderBy;
      input.orderBy = input.column;
    }
    input.column = splitTbl.column;
    input.table = splitRes.resolvedTable;
    return splitRes.tableCheck;
  }
  return undefined;
}

export async function recoverStatsLagLeadTableLookup(
  adapter: SqliteAdapter,
  input: WindowLagLeadInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  err: unknown,
): Promise<{ schema: string; table: string }> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      `${unsplitMissingField}: Invalid input: expected string, received undefined`,
      "VALIDATION_ERROR",
    );
  }
  if (input.table.includes(".")) {
    const dottedCheck = await recoverDottedLagLeadTable(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
    );
    if (dottedCheck) return dottedCheck;
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (IDENT_RE.test(cleanSchemaCandidate) && input.column.includes(".")) {
    const splitCol =
      splitDottedTableColumn(input.column) ??
      splitDottedTableColumn(unquoteIdentifier(input.column));
    if (splitCol !== null) {
      const found = await resolveFirstExistingTable(adapter, [
        `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
        `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
      ]);
      if (found) {
        input.table = found.resolvedTable;
        input.column = splitCol.column;
        return found.tableCheck;
      }
    }
  }
  if (input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    const found = await resolveFirstExistingTable(adapter, [
      ...(IDENT_RE.test(cleanSchemaCandidate)
        ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
        : []),
      ...(IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
    ]);
    if (found) {
      await applyStatsLagLeadSchemaShift(
        adapter,
        input,
        found.resolvedTable,
        rawSelectColumnsWasSingleString,
      );
      return found.tableCheck;
    }
  }
  throw err;
}

export async function recoverStatsLagLeadColumnErr(
  adapter: SqliteAdapter,
  input: WindowLagLeadInput,
  rawSelectColumnsWasSingleString: boolean,
  colErr: unknown,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  if (
    parseTableReference(input.table).schema === undefined &&
    input.partitionBy !== undefined &&
    input.partitionBy.trim() !== ""
  ) {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    const cleanTableSchema = unquoteIdentifier(input.table.trim());
    const found = await resolveFirstExistingTable(adapter, [
      ...(IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
      ...(IDENT_RE.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.column.trim()}`]
        : []),
    ]);
    if (found) {
      await applyStatsLagLeadSchemaShift(
        adapter,
        input,
        found.resolvedTable,
        rawSelectColumnsWasSingleString,
      );
      const resolvedCol = await validateColumnExists(
        adapter,
        input.table,
        input.column,
      );
      return { tableCheck: found.tableCheck, resolvedCol };
    }
  }
  throw colErr;
}
