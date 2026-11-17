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
import { ValidationError } from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import {
  extractDirectLagLeadDottedContext,
  preprocessWindowLagLeadDirectParams,
} from "../../../schemas/stats/window-lag-lead-direct-preprocess.js";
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

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

export interface ResolvedWindowLagLeadTarget {
  input: WindowLagLeadInput;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  partitionExpr: string;
}

async function prepareDirectStatsLagLeadCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<WindowLagLeadInput> {
  const directPre = preprocessWindowLagLeadDirectParams(params);
  if (directPre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowLagLead parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  let candidateParams: unknown = directPre;

  const { hasTable, schemaHint, dottedCol, dottedOrderBy } =
    extractDirectLagLeadDottedContext(params);

  if (!hasTable && isRecord(directPre)) {
    if (dottedCol !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        dottedCol.trim(),
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
      }
    } else if (dottedOrderBy !== undefined && !dottedOrderBy.includes(",")) {
      const trimmed = dottedOrderBy.trim();
      const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
      const directOrderStr =
        typeof directPre["orderBy"] === "string"
          ? directPre["orderBy"].trim()
          : "";
      const directModSuffix = ORDER_MODIFIER_RE.exec(directOrderStr)?.[1];
      const modSuffix = modMatch?.[1] ?? directModSuffix;
      const baseRef = modMatch
        ? trimmed.slice(0, modMatch.index).trim()
        : trimmed;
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
      if (!isCodeMode) {
        throw err;
      }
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
    resolvedCol = await validateColumnExists(adapter, input.table, input.column);
  } catch (colErr: unknown) {
    if (!isCodeMode) {
      throw colErr;
    }
    const recovered = await recoverStatsLagLeadColumnErr(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      colErr,
    );
    tableCheck = recovered.tableCheck;
    resolvedCol = recovered.resolvedCol;
  }

  const partitionExpr =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await sanitizePartitionBy(
          input.partitionBy,
          tableCheck.table,
          adapter,
          input.table,
        )
      : "";
  const orderByExpr = await sanitizeOrderByExpr(
    input.orderBy,
    tableCheck.table,
    adapter,
    input.table,
  );

  return {
    input,
    tableCheck,
    resolvedCol,
    orderByExpr,
    partitionExpr,
  };
}
