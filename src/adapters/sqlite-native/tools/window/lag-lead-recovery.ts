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
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import {
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  wasLagLeadSelectColumnsSingleString,
  type WindowLagLeadInput,
} from "../../../sqlite/schemas/stats/window-lag-lead.js";
import { resolveExplicitStatsSchemaTarget } from "../../../sqlite/tools/stats/basic-count-target.js";
import { splitDottedTableColumn } from "../../../sqlite/tools/stats/helpers.js";
import {
  LagLeadCodeModePostPreprocessSchema,
  LagLeadCodeModeValidationSchema,
} from "./schemas.js";
import { tryValidateWindowTable, validateColumnInTable } from "./helpers.js";
import {
  findFirstValidWindowTable,
  LAG_LEAD_IDENT_RE,
  type LagLeadTableCheck,
  resolveLagLeadPreSplitRefs,
  tryRecoverDottedLagLeadTable,
} from "./lag-lead-recovery-helpers.js";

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
  const { unsplitTableCandidate, unsplitMissingField } =
    await resolveLagLeadPreSplitRefs(adapter, rec);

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

/**
 * Shift positional Code Mode lag/lead parameters when schema was supplied
 * without an explicit schema key.
 */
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

const tryRecoverPrefixColSplitLagLead = async (
  adapter: NativeSqliteAdapter,
  input: WindowLagLeadInput,
  cleanSchemaCandidate: string,
): Promise<LagLeadTableCheck | undefined> => {
  if (
    !LAG_LEAD_IDENT_RE.test(cleanSchemaCandidate) ||
    !input.column.includes(".")
  ) {
    return undefined;
  }
  const splitCol =
    splitDottedTableColumn(input.column) ??
    splitDottedTableColumn(unquoteIdentifier(input.column));
  if (splitCol === null) {
    return undefined;
  }
  const match = await findFirstValidWindowTable(adapter, [
    `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
    `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
  ]);
  if (match === undefined) {
    return undefined;
  }
  input.table = match.table;
  input.column = splitCol.column;
  return match.check;
};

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
): Promise<LagLeadTableCheck> {
  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      `${unsplitMissingField}: Invalid input: expected string, received undefined`,
      "VALIDATION_ERROR",
    );
  }
  if (input.table.includes(".")) {
    const dottedCheck = await tryRecoverDottedLagLeadTable(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      applyNativeLagLeadSchemaShift,
    );
    if (dottedCheck !== undefined) {
      return dottedCheck;
    }
  }
  const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
  const colSplitCheck = await tryRecoverPrefixColSplitLagLead(
    adapter,
    input,
    cleanSchemaCandidate,
  );
  if (colSplitCheck !== undefined) {
    return colSplitCheck;
  }
  if (input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
    const cleanColSchema = unquoteIdentifier(input.column.trim());
    const candidates = [
      ...(LAG_LEAD_IDENT_RE.test(cleanSchemaCandidate)
        ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
        : []),
      ...(LAG_LEAD_IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
    ];
    const match = await findFirstValidWindowTable(adapter, candidates);
    if (match !== undefined) {
      await applyNativeLagLeadSchemaShift(
        adapter,
        input,
        match.table,
        rawSelectColumnsWasSingleString,
      );
      return match.check;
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
  tableCheck: LagLeadTableCheck;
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
      ...(LAG_LEAD_IDENT_RE.test(cleanColSchema)
        ? [`${cleanColSchema}.${input.table.trim()}`]
        : []),
      ...(LAG_LEAD_IDENT_RE.test(cleanTableSchema)
        ? [`${cleanTableSchema}.${input.column.trim()}`]
        : []),
    ];
    const match = await findFirstValidWindowTable(adapter, candidates);
    if (match !== undefined) {
      await applyNativeLagLeadSchemaShift(
        adapter,
        input,
        match.table,
        rawSelectColumnsWasSingleString,
      );
      const resolvedCol = await validateColumnInTable(
        adapter,
        input.table,
        input.column,
      );
      return { tableCheck: match.check, resolvedCol };
    }
  }
  throw colErr;
}
