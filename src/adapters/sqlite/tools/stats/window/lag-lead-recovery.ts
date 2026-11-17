/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_stats_windowLagLead`.
 */

import {
  splitDottedTableColumn,
  validateColumnExists,
  validateTableExists,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import {
  hasOrderModifier,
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
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowLagLeadCodeModePostPreprocessSchema,
  WindowLagLeadCodeModeValidationSchema,
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  splitRowNumberDottedRef,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "../../../schemas/stats/advanced.js";

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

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

/**
 * Prepare and validate Code Mode inputs for `sqlite_stats_windowLagLead`.
 */
export async function prepareCodeModeStatsLagLeadCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowLagLeadInput;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}> {
  const pre = preprocessWindowLagLeadPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    WindowLagLeadCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowLagLead parameters",
      "VALIDATION_ERROR",
    );
  }

  const rawSelectColumnsWasSingleString =
    wasLagLeadSelectColumnsSingleString(params) ||
    wasLagLeadSelectColumnsSingleString(pre);

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";

  const splitRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const dbSplit = await resolveDottedWithOptionalSchema(
      adapter,
      rawVal.trim(),
      rec["schema"],
    );
    return dbSplit ?? splitRowNumberDottedRef(rawVal);
  };

  const splitOrderRefWithDb = async (
    rawVal: string,
  ): Promise<{ table: string; column: string } | null> => {
    const trimmed = rawVal.trim();
    const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
    const modSuffix = modMatch?.[1];
    const baseRef = modMatch
      ? trimmed.slice(0, modMatch.index).trim()
      : trimmed;
    const dbSplit = await resolveDottedWithOptionalSchema(
      adapter,
      baseRef,
      rec["schema"],
    );
    if (dbSplit !== null) {
      return {
        table: dbSplit.table,
        column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
      };
    }
    return splitRowNumberDottedRef(rawVal);
  };

  const isTableUnset = isUnsetIdent(rec["table"]);
  const isColumnUnset = isUnsetIdent(rec["column"]);
  const isOrderUnset = isUnsetIdent(rec["orderBy"]);

  if (typeof rec["table"] === "string" && isColumnUnset) {
    const split = await splitRefWithDb(rec["table"]);
    if (split !== null) {
      unsplitTableCandidate = rec["table"];
      unsplitMissingField = "column";
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (typeof rec["column"] === "string" && isTableUnset) {
    const split = await splitRefWithDb(rec["column"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["column"] = split.column;
    }
  } else if (
    typeof rec["table"] === "string" &&
    !isColumnUnset &&
    isOrderUnset
  ) {
    const split = await splitRefWithDb(rec["table"]);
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
    const split = await splitOrderRefWithDb(rec["orderBy"]);
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  const expanded = preprocessWindowLagLeadInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  const input = WindowLagLeadCodeModePostPreprocessSchema.parse(expanded);
  return {
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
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
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (input.table.includes(".")) {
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
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (
      splitTbl !== null &&
      input.partitionBy === undefined &&
      IDENT_RE.test(cleanColSchema)
    ) {
      const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
      const candCheck = await tryValidateTable(adapter, schemaTableCandidate);
      if (candCheck) {
        input.table = schemaTableCandidate;
        input.column = splitTbl.column;
        return candCheck;
      }
    }
    if (
      splitTbl !== null &&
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
    if (splitTbl !== null) {
      const splitRes = await resolveSplitTableOrSwapped(
        adapter,
        splitTbl.table,
      );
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
    }
  }
  if (IDENT_RE.test(cleanSchemaCandidate) && input.column.includes(".")) {
    const splitCol =
      splitDottedTableColumn(input.column) ??
      splitDottedTableColumn(unquoteIdentifier(input.column));
    if (splitCol !== null) {
      for (const cand of [
        `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
        `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
      ]) {
        const check = await tryValidateTable(adapter, cand);
        if (check) {
          input.table = cand;
          input.column = splitCol.column;
          return check;
        }
      }
    }
  }
  if (input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    const candidates = [
      ...(IDENT_RE.test(cleanSchemaCandidate)
        ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
        : []),
      ...(IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateTable(adapter, cand);
      if (check) {
        await applyStatsLagLeadSchemaShift(
          adapter,
          input,
          cand,
          rawSelectColumnsWasSingleString,
        );
        return check;
      }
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
    const candidates = [
      ...(IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
      ...(IDENT_RE.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.column.trim()}`]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateTable(adapter, cand);
      if (check) {
        await applyStatsLagLeadSchemaShift(
          adapter,
          input,
          cand,
          rawSelectColumnsWasSingleString,
        );
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        return { tableCheck: check, resolvedCol };
      }
    }
  }
  throw colErr;
}
