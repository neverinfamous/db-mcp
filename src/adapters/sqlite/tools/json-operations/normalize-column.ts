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
  executeNormalizedColumnBatch,
} from "./normalize-column-batch.js";
import {
  buildNormalizeSelectQuery,
  parseNormalizeColumnParams,
  resolveAndValidateNormalizeTarget,
  validateNormalizeOccVersion,
} from "./normalize-column-helpers.js";

async function executeNormalizeBatches(
  adapter: SqliteAdapter,
  input: JsonNormalizeColumnInput,
  resolvedTarget: { safeTable: string },
  target: { safeColumn: string; isStrictBlob: boolean },
  rows: Record<string, unknown>[],
  idColumns: string[],
  unshadowedRowid: string | undefined,
): Promise<Record<string, unknown>> {
  const collected = collectNormalizedRowUpdates({
    rows,
    idColumns,
    outputFormat: input.outputFormat,
    isStrictBlob: target.isStrictBlob,
  });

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

  const normalizedCount =
    jsonbBatchRes.normalizedDelta + textBatchRes.normalizedDelta;
  const errorCount =
    collected.errorCount + jsonbBatchRes.errorDelta + textBatchRes.errorDelta;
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

  const result: Record<string, unknown> = {
    success: true,
    message: `Normalized ${normalizedCount} rows`,
    normalized: normalizedCount,
    unchanged: collected.unchangedCount,
    errors: errorCount,
    total: rows.length,
    outputFormat: input.outputFormat ?? "preserve",
  };
  if (firstError !== undefined) {
    result["firstErrorDetail"] = firstError;
  }
  return result;
}

function checkNormalizeRowsVersion(
  rows: Record<string, unknown>[],
  expectedVersion: number | undefined,
): ErrorResponse | null {
  if (expectedVersion === undefined) return null;
  const hasMismatch =
    rows.length === 0 ||
    rows.some(
      (row) =>
        row["_mcp_version_type_"] !== "integer" ||
        Number(row["_mcp_version_"]) !== expectedVersion,
    );
  if (!hasMismatch) return null;
  return formatHandlerError(
    new ConflictError(
      `Version conflict or row not found. expectedVersion ${expectedVersion} was provided but matching rows are missing or have a different _version.`,
      "CONFLICT_ERROR",
      {
        conflictType: "version_mismatch_or_not_found",
        suggestion: "Verify all matching rows exist and their version matches.",
      },
    ),
  );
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

    const { selectSql, queryParams, idColumns, unshadowedRowid } =
      await buildNormalizeSelectQuery(adapter, input, resolvedTarget, target);
    const selectResult = await adapter.executeReadQuery(selectSql, queryParams);

    const rows = selectResult.rows ?? [];
    const occConflict = checkNormalizeRowsVersion(rows, input.expectedVersion);
    if (occConflict) return occConflict;

    return await executeNormalizeBatches(
      adapter,
      input,
      resolvedTarget,
      target,
      rows,
      idColumns,
      unshadowedRowid,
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
