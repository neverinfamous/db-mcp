/**
 * Input & Target Resolution for `sqlite_stats_windowLagLead`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import { validateColumnExists, validateTableExists } from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { sanitizeOrderByExpr, sanitizePartitionBy } from "./helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";
import { preprocessWindowLagLeadDirectBase } from "../../../schemas/stats/window-lag-lead-direct-preprocess.js";
import {
  WindowLagLeadValidationSchema,
  type WindowLagLeadInput,
} from "../../../schemas/stats/advanced.js";
import {
  prepareCodeModeStatsLagLeadCandidate,
  recoverStatsLagLeadColumnErr,
  recoverStatsLagLeadExplicitSchemaErr,
  recoverStatsLagLeadTableLookup,
} from "./lag-lead-recovery.js";

export interface ResolvedWindowLagLeadTarget {
  input: WindowLagLeadInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  partitionExpr: string;
}

export async function prepareDirectStatsLagLeadCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowLagLeadInput> {
  let candidateParams: unknown = params;
  const directPre = preprocessWindowLagLeadDirectBase(params);

  if (isRecord(directPre) && directPre["table"] === undefined) {
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    let resolvedFromDotted = false;

    if (
      typeof directPre["column"] === "string" &&
      directPre["column"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column"].trim(),
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
        resolvedFromDotted = true;
      }
    }

    if (
      !resolvedFromDotted &&
      typeof directPre["orderBy"] === "string" &&
      directPre["orderBy"].includes(".") &&
      !directPre["orderBy"].includes(",")
    ) {
      const trimmed = directPre["orderBy"].trim();
      const modSplit = splitTrailingOrderByModifier(trimmed);
      const modSuffix =
        modSplit.modifier !== "" ? modSplit.modifier.trimStart() : undefined;
      const baseRef = modSuffix !== undefined ? modSplit.base.trim() : trimmed;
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
  }

  return WindowLagLeadValidationSchema.parse(candidateParams);
}

async function resolveLagLeadTableAndColumn(
  adapter: SqliteAdapter,
  input: WindowLagLeadInput,
  unsplitTableCandidate: string | undefined,
  unsplitMissingField: "column" | "orderBy",
  rawSelectColumnsWasSingleString: boolean,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
}> {
  let tableCheck: { schema: string; table: string };
  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        input.table,
        input.column,
        isCodeMode,
      );
      input.table = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        input.column = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverStatsLagLeadExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
          unsplitMissingField,
          schemaErr,
        );
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateTableExists(adapter, input.table, isCodeMode);
    } catch (err: unknown) {
      if (!isCodeMode) throw err;
      tableCheck = await recoverStatsLagLeadTableLookup(
        adapter,
        input,
        unsplitTableCandidate,
        unsplitMissingField,
        rawSelectColumnsWasSingleString,
        err,
      );
    }
  }

  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
      isCodeMode,
    );
  } catch (colErr: unknown) {
    if (!isCodeMode) throw colErr;
    const recovered = await recoverStatsLagLeadColumnErr(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      colErr,
    );
    tableCheck = recovered.tableCheck;
    resolvedCol = recovered.resolvedCol;
  }

  return { tableCheck, resolvedCol };
}

export async function resolveWindowLagLeadTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedWindowLagLeadTarget> {
  let input: WindowLagLeadInput;
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  let rawSelectColumnsWasSingleString = false;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCodeModeStatsLagLeadCandidate(
      adapter,
      params,
    );
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
    unsplitMissingField = prepared.unsplitMissingField;
    rawSelectColumnsWasSingleString = prepared.rawSelectColumnsWasSingleString;
  } else {
    input = await prepareDirectStatsLagLeadCandidate(adapter, params);
  }

  const { tableCheck, resolvedCol } = await resolveLagLeadTableAndColumn(
    adapter,
    input,
    unsplitTableCandidate,
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
    isCodeMode,
  );

  const partitionExpr =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await sanitizePartitionBy(
          input.partitionBy,
          tableCheck.table,
          adapter,
          input.table,
          isCodeMode,
        )
      : "";
  const orderByExpr = await sanitizeOrderByExpr(
    input.orderBy,
    tableCheck.table,
    adapter,
    input.table,
    isCodeMode,
  );

  return {
    input,
    tableCheck,
    resolvedCol,
    orderByExpr,
    partitionExpr,
  };
}
