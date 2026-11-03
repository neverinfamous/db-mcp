/**
 * JSON Normalize Column Batch Helpers
 *
 * Row update collection and batched SQL execution for sqlite_json_normalize_column.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  normalizeJson,
  detectJsonStorageFormat,
} from "../../json-utils.js";
import { Buffer } from "node:buffer";

export interface RowUpdateItem {
  idValues: unknown[];
  idIsBigint: boolean[];
  rowidFallback: unknown;
  rowidFallbackIsBigint: boolean;
  normalized: string;
}

export interface CollectNormalizedRowUpdatesOptions {
  rows: Record<string, unknown>[];
  idColumns: string[];
  outputFormat: "preserve" | "text" | "jsonb" | undefined;
  isStrictBlob: boolean;
}

export interface CollectedRowUpdatesResult {
  updatesJsonb: RowUpdateItem[];
  updatesText: RowUpdateItem[];
  unchangedCount: number;
  errorCount: number;
  firstError: string | undefined;
}

export function collectNormalizedRowUpdates(
  options: CollectNormalizedRowUpdatesOptions,
): CollectedRowUpdatesResult {
  const { rows, idColumns, outputFormat, isStrictBlob } = options;
  const updatesJsonb: RowUpdateItem[] = [];
  const updatesText: RowUpdateItem[] = [];
  let unchangedCount = 0;
  let errorCount = 0;
  let firstError: string | undefined;

  for (const row of rows) {
    const idValues = idColumns.map((_, i) => row[`_id_${i}_`]);
    const idIsBigint = idColumns.map(
      (_, i) => Number(row[`_id_bigint_${i}_`]) === 1,
    );
    const rowidFallback = row["_mcp_rowid_"];
    const rowidFallbackIsBigint = Number(row["_mcp_rowid_bigint_"]) === 1;
    const rawData = row["raw_data"];
    const rawType = row["raw_type"];
    const jsonData = row["json_data"];
    const isValid = row["is_valid"];
    const isJsonbCol = row["is_jsonb"];

    if (jsonData === null || jsonData === undefined) {
      if (
        isValid === 0 &&
        rawData !== null &&
        rawData !== undefined &&
        (rawType === undefined || rawType === "text" || rawType === "blob")
      ) {
        errorCount++;
        if (errorCount === 1) {
          firstError = "Malformed JSON data in column";
        }
      } else {
        unchangedCount++;
      }
      continue;
    }

    try {
      const { normalized, wasModified } = normalizeJson(jsonData);

      const wasJsonb =
        isJsonbCol !== undefined
          ? Number(isJsonbCol) === 1
          : detectJsonStorageFormat(rawData) === "jsonb";

      // Determine target format based on outputFormat parameter
      const targetFormat = outputFormat ?? "preserve";
      const shouldOutputJsonb =
        targetFormat === "jsonb" || (targetFormat === "preserve" && wasJsonb);

      const needsFormatChange =
        (wasJsonb && targetFormat === "text") ||
        (!wasJsonb && targetFormat === "jsonb");

      const rawTextStr =
        !wasJsonb && (rawData instanceof Buffer || rawData instanceof Uint8Array)
          ? Buffer.from(rawData).toString("utf8")
          : typeof rawData === "string"
            ? rawData
            : undefined;
      const isTextButMismatched =
        !wasJsonb &&
        ((rawTextStr !== undefined && rawTextStr !== normalized) ||
          (!isStrictBlob &&
            (rawData instanceof Buffer || rawData instanceof Uint8Array)));

      if (wasModified || needsFormatChange || isTextButMismatched) {
        const updateItem: RowUpdateItem = {
          idValues,
          idIsBigint,
          rowidFallback,
          rowidFallbackIsBigint,
          normalized,
        };
        if (shouldOutputJsonb) {
          updatesJsonb.push(updateItem);
        } else {
          updatesText.push(updateItem);
        }
      } else {
        unchangedCount++;
      }
    } catch (rowError: unknown) {
      errorCount++;
      if (errorCount === 1) {
        firstError =
          rowError instanceof Error ? rowError.message : String(rowError);
      }
    }
  }

  return {
    updatesJsonb,
    updatesText,
    unchangedCount,
    errorCount,
    firstError,
  };
}

export interface ExecuteNormalizedColumnBatchOptions {
  adapter: SqliteAdapter;
  table: string;
  column: string;
  idColumns: string[];
  unshadowedRowid: string | undefined;
  expectedVersion: number | undefined;
  isStrictBlob: boolean;
  batchUpdates: RowUpdateItem[];
  isJsonb: boolean;
}

export interface BatchExecutionCounts {
  normalizedDelta: number;
  errorDelta: number;
  firstBatchError: string | undefined;
}

export async function executeNormalizedColumnBatch(
  options: ExecuteNormalizedColumnBatchOptions,
): Promise<BatchExecutionCounts> {
  const {
    adapter,
    table,
    column,
    idColumns,
    unshadowedRowid,
    expectedVersion,
    isStrictBlob,
    batchUpdates,
    isJsonb,
  } = options;

  let normalizedDelta = 0;
  let errorDelta = 0;
  let firstBatchError: string | undefined;

  const versionUpdate =
    expectedVersion !== undefined ? ", _version = _version + 1" : "";
  const valExpr = isJsonb
    ? "jsonb(?)"
    : isStrictBlob
      ? "CAST(? AS BLOB)"
      : "?";
  const BATCH_SIZE = 50;

  for (let i = 0; i < batchUpdates.length; i += BATCH_SIZE) {
    const batch = batchUpdates.slice(i, i + BATCH_SIZE);
    const hasNullId = batch.some((u) => u.idValues.some((v) => v === null));

    if (idColumns.length === 1 && !hasNullId) {
      const pkCol = idColumns[0];
      const params: unknown[] = [];
      let sql = `UPDATE ${table} SET ${column} = CASE ${pkCol} `;
      for (const u of batch) {
        const idPlaceholder = u.idIsBigint[0] ? "CAST(? AS INTEGER)" : "?";
        sql += `WHEN ${idPlaceholder} THEN ${valExpr} `;
        params.push(u.idValues[0], u.normalized);
      }
      sql += `ELSE ${column} END${versionUpdate} WHERE ${pkCol} IN (`;
      sql +=
        batch
          .map((u) => (u.idIsBigint[0] ? "CAST(? AS INTEGER)" : "?"))
          .join(",") + `)`;
      for (const u of batch) params.push(u.idValues[0]);
      if (expectedVersion !== undefined) {
        sql += ` AND typeof(_version) = 'integer' AND _version = ?`;
        params.push(expectedVersion);
      }

      try {
        await adapter.executeWriteQuery(sql, params);
        normalizedDelta += batch.length;
        continue;
      } catch {
        // Fallback to sequential to isolate the error
      }
    }

    // Sequential fallback (also used natively for composite PKs and NULL PKs)
    for (const u of batch) {
      try {
        const whereParts: string[] = [];
        const whereBindParams: unknown[] = [];
        const rowHasNullId = u.idValues.some((v) => v === null);
        if (
          rowHasNullId &&
          unshadowedRowid !== undefined &&
          u.rowidFallback !== undefined &&
          u.rowidFallback !== null
        ) {
          const rowidPlaceholder = u.rowidFallbackIsBigint
            ? "CAST(? AS INTEGER)"
            : "?";
          whereParts.push(`${unshadowedRowid} = ${rowidPlaceholder}`);
          whereBindParams.push(u.rowidFallback);
        } else {
          idColumns.forEach((c, idx) => {
            const val = u.idValues[idx];
            if (val === null) {
              whereParts.push(`${c} IS NULL`);
            } else {
              const valPlaceholder = u.idIsBigint[idx]
                ? "CAST(? AS INTEGER)"
                : "?";
              whereParts.push(`${c} = ${valPlaceholder}`);
              whereBindParams.push(val);
            }
          });
        }
        if (expectedVersion !== undefined) {
          whereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
          whereBindParams.push(expectedVersion);
        }
        const whereClauseStr = whereParts.join(" AND ");
        const updateSql = `UPDATE ${table} SET ${column} = ${valExpr}${versionUpdate} WHERE ${whereClauseStr}`;
        await adapter.executeWriteQuery(updateSql, [
          u.normalized,
          ...whereBindParams,
        ]);
        normalizedDelta++;
      } catch (rowError: unknown) {
        errorDelta++;
        firstBatchError ??=
          rowError instanceof Error ? rowError.message : String(rowError);
      }
    }
  }

  return { normalizedDelta, errorDelta, firstBatchError };
}
