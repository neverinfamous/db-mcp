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
import { logger } from "../../../../utils/logger/index.js";
import { redactString } from "../../../../utils/redaction.js";
import { Buffer } from "node:buffer";

let normalizeSavepointCounter = 0;

export interface LazyNormalizeTxnState {
  active: boolean;
  inTxn: boolean;
  savepointName: string;
}

export async function ensureNormalizeTxnStarted(
  adapter: SqliteAdapter,
  state: LazyNormalizeTxnState,
): Promise<void> {
  if (state.active) return;
  const isTxnSupported = adapter.getCapabilities?.().transactions ?? false;
  if (isTxnSupported) {
    try {
      await adapter.executeWriteQuery("BEGIN IMMEDIATE;");
      state.inTxn = true;
      state.active = true;
      return;
    } catch {
      // Fall through to savepoint when already inside an active transaction
    }
  }
  state.savepointName = `norm_col_${String(Date.now())}_${String(++normalizeSavepointCounter)}`;
  await adapter.executeWriteQuery(`SAVEPOINT ${state.savepointName}`);
  state.inTxn = false;
  state.active = true;
}

export async function finishNormalizeTxn(
  adapter: SqliteAdapter,
  state: LazyNormalizeTxnState,
  commit: boolean,
): Promise<void> {
  if (!state.active) return;
  const logRollbackFailure =
    (op: string) =>
    (err: unknown): void => {
      logger.warning(
        `Failed ${op} during normalize-column cleanup: ${redactString(err instanceof Error ? err.message : String(err))}`,
        { module: "SQLITE", operation: "normalizeColumn" },
      );
    };
  if (commit) {
    if (state.inTxn) {
      await adapter.executeWriteQuery("COMMIT;");
    } else {
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${state.savepointName}`);
    }
    return;
  }
  if (state.inTxn) {
    await adapter
      .executeWriteQuery("ROLLBACK;")
      .catch(logRollbackFailure("ROLLBACK"));
  } else {
    // [INVARIANT]: ROLLBACK TO SAVEPOINT keeps the savepoint active in SQLite; RELEASE SAVEPOINT must follow to avoid leaking transaction state.
    await adapter
      .executeWriteQuery(`ROLLBACK TO SAVEPOINT ${state.savepointName}`)
      .catch(logRollbackFailure(`ROLLBACK TO SAVEPOINT ${state.savepointName}`));
    await adapter
      .executeWriteQuery(`RELEASE SAVEPOINT ${state.savepointName}`)
      .catch(logRollbackFailure(`RELEASE SAVEPOINT ${state.savepointName}`));
  }
}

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

type RowClassificationOutcome =
  | { kind: "jsonb"; item: RowUpdateItem }
  | { kind: "text"; item: RowUpdateItem }
  | { kind: "unchanged" }
  | { kind: "error"; message: string };

function classifyNormalizedRowUpdate(
  row: Record<string, unknown>,
  idColumns: string[],
  outputFormat: "preserve" | "text" | "jsonb" | undefined,
  isStrictBlob: boolean,
): RowClassificationOutcome {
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
      return { kind: "error", message: "Malformed JSON data in column" };
    }
    return { kind: "unchanged" };
  }

  try {
    const { normalized, wasModified } = normalizeJson(jsonData);
    const wasJsonb =
      isJsonbCol !== undefined
        ? Number(isJsonbCol) === 1
        : detectJsonStorageFormat(rawData) === "jsonb";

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

    if (!wasModified && !needsFormatChange && !isTextButMismatched) {
      return { kind: "unchanged" };
    }

    const item: RowUpdateItem = {
      idValues: idColumns.map((_, i) => row[`_id_${i}_`]),
      idIsBigint: idColumns.map((_, i) => Number(row[`_id_bigint_${i}_`]) === 1),
      rowidFallback: row["_mcp_rowid_"],
      rowidFallbackIsBigint: Number(row["_mcp_rowid_bigint_"]) === 1,
      normalized,
    };
    return shouldOutputJsonb ? { kind: "jsonb", item } : { kind: "text", item };
  } catch (rowError: unknown) {
    return {
      kind: "error",
      message: rowError instanceof Error ? rowError.message : String(rowError),
    };
  }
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
    const outcome = classifyNormalizedRowUpdate(
      row,
      idColumns,
      outputFormat,
      isStrictBlob,
    );
    if (outcome.kind === "jsonb") {
      updatesJsonb.push(outcome.item);
    } else if (outcome.kind === "text") {
      updatesText.push(outcome.item);
    } else if (outcome.kind === "unchanged") {
      unchangedCount++;
    } else {
      errorCount++;
      firstError ??= outcome.message;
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
  versionConflict: boolean;
}

async function tryExecutePkBatchUpdate(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  pkCol: string,
  valExpr: string,
  versionUpdate: string,
  expectedVersion: number | undefined,
  batch: RowUpdateItem[],
): Promise<{ ok: boolean; rowsAffected: number }> {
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
    const result = await adapter.executeWriteQuery(sql, params);
    return { ok: true, rowsAffected: result.rowsAffected ?? 0 };
  } catch {
    return { ok: false, rowsAffected: 0 };
  }
}

function buildFallbackRowWhere(
  u: RowUpdateItem,
  idColumns: string[],
  unshadowedRowid: string | undefined,
  expectedVersion: number | undefined,
): { whereClauseStr: string; whereBindParams: unknown[] } {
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
  return { whereClauseStr: whereParts.join(" AND "), whereBindParams };
}

async function executeFallbackUpdateBatch(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  valExpr: string,
  versionUpdate: string,
  idColumns: string[],
  unshadowedRowid: string | undefined,
  expectedVersion: number | undefined,
  batch: RowUpdateItem[],
): Promise<BatchExecutionCounts> {
  let normalizedDelta = 0;
  let errorDelta = 0;
  let firstBatchError: string | undefined;
  let versionConflict = false;

  await batch.reduce<Promise<void>>(async (chain, u) => {
    await chain;
    try {
      const { whereClauseStr, whereBindParams } = buildFallbackRowWhere(
        u,
        idColumns,
        unshadowedRowid,
        expectedVersion,
      );
      const updateSql = `UPDATE ${table} SET ${column} = ${valExpr}${versionUpdate} WHERE ${whereClauseStr}`;
      const res = await adapter.executeWriteQuery(updateSql, [
        u.normalized,
        ...whereBindParams,
      ]);
      const affected = res.rowsAffected ?? 0;
      if (affected > 0) {
        normalizedDelta += affected;
      } else {
        errorDelta++;
        if (expectedVersion !== undefined) {
          versionConflict = true;
        }
        firstBatchError ??=
          expectedVersion !== undefined
            ? `Version conflict or row not found for expectedVersion ${expectedVersion}`
            : "Target row no longer exists";
      }
    } catch (rowError: unknown) {
      errorDelta++;
      firstBatchError ??=
        rowError instanceof Error ? rowError.message : String(rowError);
    }
  }, Promise.resolve());

  return { normalizedDelta, errorDelta, firstBatchError, versionConflict };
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
  let versionConflict = false;

  const versionUpdate =
    expectedVersion !== undefined ? ", _version = _version + 1" : "";
  const valExpr = isJsonb
    ? "jsonb(?)"
    : isStrictBlob
      ? "CAST(? AS BLOB)"
      : "?";
  const BATCH_SIZE = 50;
  const batches: RowUpdateItem[][] = [];
  for (let i = 0; i < batchUpdates.length; i += BATCH_SIZE) {
    batches.push(batchUpdates.slice(i, i + BATCH_SIZE));
  }

  const pkCol = idColumns.length === 1 ? idColumns[0] : undefined;
  await batches.reduce<Promise<void>>(async (chain, batch) => {
    await chain;
    const hasNullId = batch.some((u) => u.idValues.some((v) => v === null));
    if (pkCol !== undefined && !hasNullId) {
      const batchRes = await tryExecutePkBatchUpdate(
        adapter,
        table,
        column,
        pkCol,
        valExpr,
        versionUpdate,
        expectedVersion,
        batch,
      );
      if (batchRes.ok) {
        normalizedDelta += batchRes.rowsAffected;
        if (batchRes.rowsAffected < batch.length) {
          errorDelta += batch.length - batchRes.rowsAffected;
          if (expectedVersion !== undefined) {
            versionConflict = true;
          }
          firstBatchError ??=
            expectedVersion !== undefined
              ? `Version conflict or missing row during batch update (expected ${batch.length}, updated ${batchRes.rowsAffected})`
              : `Missing row during batch update (expected ${batch.length}, updated ${batchRes.rowsAffected})`;
        }
        return;
      }
    }

    const fallbackCounts = await executeFallbackUpdateBatch(
      adapter,
      table,
      column,
      valExpr,
      versionUpdate,
      idColumns,
      unshadowedRowid,
      expectedVersion,
      batch,
    );
    normalizedDelta += fallbackCounts.normalizedDelta;
    errorDelta += fallbackCounts.errorDelta;
    versionConflict ||= fallbackCounts.versionConflict;
    firstBatchError ??= fallbackCounts.firstBatchError;
  }, Promise.resolve());

  return { normalizedDelta, errorDelta, firstBatchError, versionConflict };
}
