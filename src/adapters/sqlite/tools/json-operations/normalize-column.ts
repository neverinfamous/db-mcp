/**
 * JSON Normalize Column Tool
 *
 * Normalize JSON data in a column (sort keys, compact format) for consistent
 * storage and comparison.
 */

import {
  JsonNormalizeColumnOutputSchema,
  JsonNormalizeColumnSchema,
  type JsonNormalizeColumnInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { runAsyncChunkLoop } from "../../../sqlite-helpers.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  collectNormalizedRowUpdates,
  ensureNormalizeTxnStarted,
  executeNormalizedColumnBatch,
  finishNormalizeTxn,
  type BatchExecutionCounts,
  type LazyNormalizeTxnState,
} from "./normalize-column-batch.js";
import {
  NORMALIZE_READ_CHUNK_SIZE,
  buildNormalizeChunkQuery,
  buildNormalizeSelectQuery,
  extractLastNormalizeRowid,
  parseNormalizeColumnParams,
  resolveAndValidateNormalizeTarget,
  validateNormalizeOccVersion,
  type NormalizeChunkCursor,
  type NormalizeSelectQueryPlan,
} from "./normalize-column-helpers.js";

async function runNormalizeBatchPair(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { safeTable: string },
  target: { safeColumn: string; isStrictBlob: boolean },
  idColumns: string[],
  unshadowedRowid: string | undefined,
  collected: ReturnType<typeof collectNormalizedRowUpdates>,
): Promise<{
  jsonbBatchRes: BatchExecutionCounts;
  textBatchRes: BatchExecutionCounts;
  firstError: string | undefined;
}> {
  const jsonbBatchRes = await executeNormalizedColumnBatch({
    adapter,
    table: resolvedTarget.safeTable,
    column: target.safeColumn,
    idColumns,
    unshadowedRowid,
    expectedVersion: input.expectedVersion,
    isStrictBlob: target.isStrictBlob,
    batchUpdates: collected.updatesJsonb,
    isJsonb: true,
  });
  const textBatchRes = await executeNormalizedColumnBatch({
    adapter,
    table: resolvedTarget.safeTable,
    column: target.safeColumn,
    idColumns,
    unshadowedRowid,
    expectedVersion: input.expectedVersion,
    isStrictBlob: target.isStrictBlob,
    batchUpdates: collected.updatesText,
    isJsonb: false,
  });

  const firstError =
    collected.firstError ??
    jsonbBatchRes.firstBatchError ??
    textBatchRes.firstBatchError;

  if (
    input.expectedVersion !== undefined &&
    (jsonbBatchRes.versionConflict || textBatchRes.versionConflict)
  ) {
    throw new ConflictError(
      firstError ??
        `Version conflict or missing row during normalization (expectedVersion ${input.expectedVersion}).`,
      "CONFLICT_ERROR",
      {
        conflictType: "version_mismatch_or_not_found",
        suggestion: "Re-read row versions and retry normalization.",
      },
    );
  }
  return { jsonbBatchRes, textBatchRes, firstError };
}

interface NormalizeAccumulator {
  normalizedCount: number;
  unchangedCount: number;
  errorCount: number;
  totalCount: number;
  firstError: string | undefined;
}

function createNormalizeOccConflict(expectedVersion: number): ConflictError {
  return new ConflictError(
    `Version conflict or row not found. expectedVersion ${expectedVersion} was provided but matching rows are missing or have a different _version.`,
    "CONFLICT_ERROR",
    {
      conflictType: "version_mismatch_or_not_found",
      suggestion: "Verify all matching rows exist and their version matches.",
    },
  );
}

function assertNormalizeChunkVersion(
  rows: Record<string, unknown>[],
  totalSoFar: number,
  expectedVersion: number | undefined,
): void {
  if (expectedVersion === undefined) return;
  if (rows.length === 0) {
    if (totalSoFar === 0) throw createNormalizeOccConflict(expectedVersion);
    return;
  }
  if (
    rows.some(
      (row) =>
        row["_mcp_version_type_"] !== "integer" ||
        Number(row["_mcp_version_"]) !== expectedVersion,
    )
  ) {
    throw createNormalizeOccConflict(expectedVersion);
  }
}

async function processNextNormalizeChunk(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { safeTable: string },
  target: { safeColumn: string; isStrictBlob: boolean },
  plan: NormalizeSelectQueryPlan,
  txnState: LazyNormalizeTxnState,
  acc: NormalizeAccumulator,
  cursor: NormalizeChunkCursor,
): Promise<void> {
  await runAsyncChunkLoop(async (): Promise<boolean> => {
    const { chunkSql, chunkParams } = buildNormalizeChunkQuery(
      resolvedTarget.safeTable,
      plan.selectColsClause,
      plan.whereClauseSql,
      plan.queryParams,
      plan.unshadowedRowid,
      cursor,
    );
    const selectResult = await adapter.executeReadQuery(chunkSql, chunkParams);
    const rows = selectResult.rows ?? [];
    assertNormalizeChunkVersion(rows, acc.totalCount, input.expectedVersion);
    if (rows.length === 0) return false;

    acc.totalCount += rows.length;
    const collected = collectNormalizedRowUpdates({
      rows,
      idColumns: plan.idColumns,
      outputFormat: input.outputFormat,
      isStrictBlob: target.isStrictBlob,
    });

    acc.unchangedCount += collected.unchangedCount;
    if (collected.updatesJsonb.length > 0 || collected.updatesText.length > 0) {
      await ensureNormalizeTxnStarted(adapter, txnState);
      const { jsonbBatchRes, textBatchRes, firstError } = await runNormalizeBatchPair(
        adapter,
        input,
        resolvedTarget,
        target,
        plan.idColumns,
        plan.unshadowedRowid,
        collected,
      );
      acc.normalizedCount +=
        jsonbBatchRes.normalizedDelta + textBatchRes.normalizedDelta;
      acc.errorCount +=
        collected.errorCount + jsonbBatchRes.errorDelta + textBatchRes.errorDelta;
      acc.firstError ??= firstError;
    } else {
      acc.errorCount += collected.errorCount;
      acc.firstError ??= collected.firstError;
    }

    if (rows.length < NORMALIZE_READ_CHUNK_SIZE) return false;
    if (plan.unshadowedRowid !== undefined) {
      cursor.lastRowid = extractLastNormalizeRowid(
        rows[rows.length - 1],
        plan.useRowId,
      );
    } else {
      cursor.offset += rows.length;
    }
    return true;
  });
}

async function runChunkedNormalizeExecution(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { safeTable: string },
  target: { safeColumn: string; isStrictBlob: boolean },
  plan: NormalizeSelectQueryPlan,
): Promise<Record<string, unknown>> {
  const txnState: LazyNormalizeTxnState = {
    active: false,
    inTxn: false,
    savepointName: "",
  };
  const acc: NormalizeAccumulator = {
    normalizedCount: 0,
    unchangedCount: 0,
    errorCount: 0,
    totalCount: 0,
    firstError: undefined,
  };
  try {
    await processNextNormalizeChunk(
      adapter,
      input,
      resolvedTarget,
      target,
      plan,
      txnState,
      acc,
      { lastRowid: undefined, offset: 0 },
    );
    await finishNormalizeTxn(adapter, txnState, true);
  } catch (err: unknown) {
    await finishNormalizeTxn(adapter, txnState, false);
    throw err;
  }

  const result: Record<string, unknown> = {
    success: true,
    message: `Normalized ${acc.normalizedCount} rows`,
    normalized: acc.normalizedCount,
    unchanged: acc.unchangedCount,
    errors: acc.errorCount,
    total: acc.totalCount,
    outputFormat: input.outputFormat ?? "preserve",
  };
  if (acc.firstError !== undefined) {
    result["firstErrorDetail"] = acc.firstError;
  }
  return result;
}

async function handleJsonNormalizeColumn(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonNormalizeColumnInput;
  try {
    input = await parseNormalizeColumnParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    if (input.outputFormat === "jsonb" && !isJsonbSupported()) {
      throw new ValidationError(
        "JSONB format requires SQLite 3.45.0 or newer",
        "VALIDATION_ERROR",
      );
    }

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
    const target = await resolveAndValidateNormalizeTarget(
      adapter,
      input,
      resolvedTarget,
      isCodeMode,
    );
    const occError = await validateNormalizeOccVersion(
      adapter,
      input.table,
      resolvedTarget,
      input.expectedVersion,
      isCodeMode,
    );
    if (occError) return occError;

    const plan = await buildNormalizeSelectQuery(
      adapter,
      input,
      resolvedTarget,
      target,
    );

    return await runChunkedNormalizeExecution(
      adapter,
      input,
      resolvedTarget,
      target,
      plan,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Normalize JSON data in a column for consistent storage
 *
 * Handles both text JSON and JSONB binary format by using SQL's json()
 * function to read the data as text before JavaScript processing.
 */
export function createJsonNormalizeColumnTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_normalize_column",
    description:
      "Normalize JSON data in a column (sort keys, compact format) for consistent storage and comparison.",
    group: "json",
    inputSchema: JsonNormalizeColumnSchema,
    outputSchema: JsonNormalizeColumnOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Normalize JSON Column"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonNormalizeColumn(adapter, params, context),
  };
}
