/**
 * Code Mode input preparation and table/clause recovery helpers for
 * `sqlite_window_lag_lead`.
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
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../sqlite/schemas/stats/percentile-corr-coercion.js";
import {
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "../../../sqlite/schemas/stats/window-lag-lead.js";
import { splitRowNumberDottedRef } from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  LagLeadCodeModePostPreprocessSchema,
  LagLeadCodeModeValidationSchema,
} from "./schemas.js";
import {
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
  tryValidateWindowTable,
  validateColumnInTable,
} from "./helpers.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

/**
 * Prepare and validate Code Mode inputs for `sqlite_window_lag_lead`.
 */
export async function prepareCodeModeLagLeadCandidate(
  adapter: NativeSqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowLagLeadInput;
  unsplitTableCandidate: string | undefined;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
}> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  const pre = preprocessWindowLagLeadPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    LagLeadCodeModeValidationSchema.parse(params);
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
      sqliteAdapter,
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
      sqliteAdapter,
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
  const input = LagLeadCodeModePostPreprocessSchema.parse(expanded);
  return {
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}

export async function applyNativeLagLeadSchemaShift(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  resolvedTableRef: string,
  rawSelectColumnsWasSingleString: boolean,
): Promise<void> {
  const maskedOrder = input.orderBy
    .trim()
    .replace(
      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
      "col",
    );
  const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(maskedOrder);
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
      await validateColumnInTable(adapter, input.table, input.defaultValue);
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
      await validateColumnInTable(adapter, input.table, candidatePart);
      input.partitionBy = candidatePart;
      input.selectColumns = undefined;
    } catch {
      // keep selectColumns as-is
    }
  }
}

/**
 * Recover explicit-schema lookup errors in Code Mode when `table.column` was split.
 */
export async function recoverNativeLagLeadExplicitSchemaErr(
  adapter: NativeSqliteAdapter,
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
        asSqliteAdapter(adapter),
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

/**
 * Recover Code Mode table lookup failures caused by dotted or swapped args.
 */
export async function recoverNativeLagLeadTableLookup(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  err: unknown,
): Promise<{ schema?: string; table: string }> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      `${unsplitMissingField}: Invalid input: expected string, received undefined`,
      "VALIDATION_ERROR",
    );
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  if (input.table.includes(".")) {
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
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    if (
      splitTbl !== null &&
      input.partitionBy === undefined &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
    ) {
      const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
      const candCheck = await tryValidateWindowTable(
        adapter,
        schemaTableCandidate,
      );
      if (candCheck) {
        input.table = schemaTableCandidate;
        input.column = splitTbl.column;
        return candCheck;
      }
    }
    if (
      splitTbl !== null &&
      input.partitionBy !== undefined &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquoteIdentifier(splitTbl.table))
    ) {
      const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.column.trim())}`)}`;
      const recombinedCheck = await tryValidateWindowTable(
        adapter,
        recombinedTable,
      );
      if (recombinedCheck) {
        await applyNativeLagLeadSchemaShift(
          adapter,
          input,
          recombinedTable,
          rawSelectColumnsWasSingleString,
        );
        return recombinedCheck;
      }
    }
    if (splitTbl !== null) {
      const splitRes = await resolveNativeWindowSplitTableOrSwapped(
        adapter,
        splitTbl.table,
      );
      if (splitRes !== undefined) {
        const maskedOrder = input.orderBy
          .trim()
          .replace(
            /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
            "col",
          );
        if (/\S+\s+(?:asc|desc|nulls)\b/i.test(maskedOrder)) {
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
  if (
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
    input.column.includes(".")
  ) {
    const splitCol =
      splitDottedTableColumn(input.column) ??
      splitDottedTableColumn(unquoteIdentifier(input.column));
    if (splitCol !== null) {
      for (const cand of [
        `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
        `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
      ]) {
        const check = await tryValidateWindowTable(adapter, cand);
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
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate)
        ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
        : []),
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateWindowTable(adapter, cand);
      if (check) {
        await applyNativeLagLeadSchemaShift(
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

/**
 * Recover Code Mode target column failure caused by swapped positional args.
 */
export async function recoverNativeLagLeadColumnErr(
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  rawSelectColumnsWasSingleString: boolean,
  colErr: unknown,
): Promise<{
  tableCheck: { schema?: string; table: string };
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
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
      ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.column.trim()}`]
        : []),
    ];
    for (const cand of candidates) {
      const check = await tryValidateWindowTable(adapter, cand);
      if (check) {
        await applyNativeLagLeadSchemaShift(
          adapter,
          input,
          cand,
          rawSelectColumnsWasSingleString,
        );
        const resolvedCol = await validateColumnInTable(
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
