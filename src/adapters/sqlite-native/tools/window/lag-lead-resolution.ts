/**
 * Input & Target Resolution for `sqlite_window_lag_lead`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { asSqliteAdapter } from "../../adapter-capabilities.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../sqlite/schemas/stats/basic-count-direct-preprocess.js";
import type { WindowLagLeadInput } from "../../../sqlite/schemas/stats/window-lag-lead.js";
import {
  extractDirectLagLeadDottedContext,
  preprocessWindowLagLeadDirectParams,
} from "../../../sqlite/schemas/stats/window-lag-lead-direct-preprocess.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../../../sqlite/tools/stats/basic-count-target.js";
import { LagLeadValidationSchema } from "./schemas.js";
import {
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  validateWindowTableExists,
} from "./helpers.js";
import {
  prepareCodeModeLagLeadCandidate,
  recoverNativeLagLeadColumnErr,
  recoverNativeLagLeadExplicitSchemaErr,
  recoverNativeLagLeadTableLookup,
} from "./lag-lead-recovery.js";

export interface ResolvedNativeLagLeadTarget {
  input: WindowLagLeadInput;
  normalizedDirection: string;
  tableCheck: { schema?: string; table: string };
  resolvedCol: string;
  orderByExpr: string;
  sanitizedPartition: string;
}

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function prepareDirectNativeLagLeadCandidate(
  adapter: NativeSqliteAdapter,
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
    const sqliteAdapter = asSqliteAdapter(adapter);
    if (dottedCol !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        sqliteAdapter,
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
        sqliteAdapter,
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

  return LagLeadValidationSchema.parse(candidateParams);
}

export async function resolveNativeLagLeadTarget(
  adapter: NativeSqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedNativeLagLeadTarget> {
  const sqliteAdapter = asSqliteAdapter(adapter);
  let input: WindowLagLeadInput;
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  let rawSelectColumnsWasSingleString = false;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCodeModeLagLeadCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
    unsplitMissingField = prepared.unsplitMissingField;
    rawSelectColumnsWasSingleString = prepared.rawSelectColumnsWasSingleString;
  } else {
    input = await prepareDirectNativeLagLeadCandidate(adapter, params);
  }

  const normalizedDirection = input.direction.toLowerCase();
  let tableCheck: { schema?: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        sqliteAdapter,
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
        return await recoverNativeLagLeadExplicitSchemaErr(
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
      tableCheck = await validateWindowTableExists(
        adapter,
        input.table,
        isCodeMode,
      );
    } catch (err: unknown) {
      if (!isCodeMode) {
        throw err;
      }
      tableCheck = await recoverNativeLagLeadTableLookup(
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
    resolvedCol = await validateColumnInTable(
      adapter,
      input.table,
      input.column,
    );
  } catch (colErr: unknown) {
    if (!isCodeMode) {
      throw colErr;
    }
    const recovered = await recoverNativeLagLeadColumnErr(
      adapter,
      input,
      rawSelectColumnsWasSingleString,
      colErr,
    );
    tableCheck = recovered.tableCheck;
    resolvedCol = recovered.resolvedCol;
  }

  const orderByExpr = await validateOrderByColumns(
    adapter,
    input.table,
    input.orderBy,
  );
  const sanitizedPartition =
    input.partitionBy !== undefined && input.partitionBy !== ""
      ? await validatePartitionByColumns(
          adapter,
          input.table,
          input.partitionBy,
        )
      : "";

  return {
    input,
    normalizedDirection,
    tableCheck,
    resolvedCol,
    orderByExpr,
    sanitizedPartition,
  };
}
