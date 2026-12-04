/**
 * JSON Diff Tool
 *
 * Compares two JSON paths within the same row to identify differences.
 * Useful for before/after comparisons, schema change tracking, and
 * data validation across nested JSON structures.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonDiffSchema,
  JsonDiffValidationSchema,
  JsonDiffCodeModeValidationSchema,
  JsonDiffOutputSchema,
  prepareJsonDiffForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonDiffInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import { validateJsonDiffPath } from "./diff-helpers.js";
import {
  appendDiffBatchRows,
  buildDiffSqlPlan,
  executeDiffBatchWithFallback,
  type DiffBatchState,
} from "./diff-query-helpers.js";

export {
  validateJsonDiffPath,
  parseNumericTokenForDiff,
  parseJsonForDiff,
  isDeepEqual,
  splitTopLevelCommaPaths,
  parseDiffSideValue,
  extractDiffRowId,
} from "./diff-helpers.js";

/** Hard cap to prevent OOM on large tables */
export const MAX_LIMIT = 100;
const MAX_ITERATIONS = 50;

async function parseJsonDiffParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonDiffInput> {
  if (!isCodeMode) {
    return JsonDiffValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonDiffCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "diff",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonDiffCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = prepareJsonDiffForShift(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonDiffCodeModeValidationSchema.parse(pre);
  }
  const aliasedParams = await resolveDottedTableColumnParam(adapter, pre);
  return JsonDiffCodeModeValidationSchema.parse(aliasedParams);
}

async function fetchDiffBatchesLoop(
  adapter: SqliteAdapter,
  state: DiffBatchState,
  queryParams: unknown[],
  batchSize: number,
  input: JsonDiffInput,
  effectiveLimit: number,
): Promise<void> {
  if (
    state.diffs.length >= effectiveLimit ||
    !state.hasMore ||
    state.iterations >= MAX_ITERATIONS
  ) {
    return;
  }
  state.iterations++;
  const rows = await executeDiffBatchWithFallback(
    adapter,
    state,
    queryParams,
    batchSize,
  );
  if (rows.length < batchSize) {
    state.hasMore = false;
  }
  state.offset += rows.length;
  const lastRow = rows[rows.length - 1];
  if (
    state.unshadowedRowid !== undefined &&
    lastRow &&
    typeof lastRow["__mcp_rowid__"] === "number" &&
    Number.isSafeInteger(lastRow["__mcp_rowid__"])
  ) {
    state.lastRowid = lastRow["__mcp_rowid__"];
  } else if (state.unshadowedRowid !== undefined && rows.length >= batchSize) {
    // Fallback to OFFSET pagination if rowid exceeded JS safe int range or wasn't numeric
    state.unshadowedRowid = undefined;
    state.lastRowid = null;
  }
  appendDiffBatchRows(rows, state, input, effectiveLimit);
  return fetchDiffBatchesLoop(
    adapter,
    state,
    queryParams,
    batchSize,
    input,
    effectiveLimit,
  );
}

async function handleJsonDiff(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  try {
    const input = await parseJsonDiffParams(adapter, params, isCodeMode);
    const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
    if (effectiveLimit < 1) {
      throw new ValidationError("limit must be at least 1");
    }

    validateJsonDiffPath(input.path1, "path1");
    validateJsonDiffPath(input.path2, "path2");

    const tableError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (tableError) return tableError;

    const resolvedTarget = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    const { safeColumn: column, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    const plan = await buildDiffSqlPlan(
      adapter,
      input,
      resolvedTarget,
      column,
      normalizedConditions,
    );
    const batchSize = input.onlyDifferences
      ? Math.min(1000, Math.max(50, (effectiveLimit + input.offset) * 2))
      : Math.max(50, effectiveLimit);
    const state: DiffBatchState = {
      baseSql: plan.baseSql,
      rowidSelectExpr: plan.rowidSelectExpr,
      unshadowedRowid: plan.unshadowedRowid,
      fallbackOrderExpr: plan.fallbackOrderExpr,
      pkColumns: plan.pkColumns,
      diffs: [],
      lastRowid: null,
      offset: input.onlyDifferences ? 0 : input.offset,
      skippedDiffs: 0,
      hasMore: true,
      iterations: 0,
    };

    await fetchDiffBatchesLoop(
      adapter,
      state,
      plan.queryParams,
      batchSize,
      input,
      effectiveLimit,
    );

    return {
      success: true,
      rowCount: state.diffs.length,
      diffs: state.diffs,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createJsonDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_diff",
    description:
      "Compare two JSON paths within the same row to find differences. Returns each row's values at both paths and whether they are identical. Useful for before/after comparisons in JSON columns.",
    group: "json",
    inputSchema: JsonDiffSchema,
    outputSchema: JsonDiffOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Diff"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonDiff(adapter, params, context),
  };
}
