/**
 * Vector Batch Store Write Helpers
 *
 * Extracted transactional batch UPSERT and constraint-less fallback writes
 * for `sqlite_vector_batch_store`.
 */

import { verifyVectorColumnsExist } from "./table-resolution.js";
import type {
  BatchStoreTargetInfo,
  NormalizedBatchGroup,
  NormalizedBatchRow,
} from "./batch-store-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { logger } from "../../../../utils/logger/index.js";
import { redactString } from "../../../../utils/redaction.js";

async function writeChunkFallbackRows(
  adapter: SqliteAdapter,
  chunk: NormalizedBatchRow[],
  target: BatchStoreTargetInfo,
  hasDimsColumn: boolean,
  quotedCols: string[],
  metadataCols: string,
): Promise<void> {
  await verifyVectorColumnsExist(adapter, target.resolvedTable, [
    { rawCol: target.rawIdCol, allowRowid: true },
    { rawCol: target.rawVectorCol },
  ]);
  const fallbackMetaSet =
    quotedCols.length > 0
      ? ", " + quotedCols.map((qCol) => `${qCol} = ?`).join(", ")
      : "";
  const fallbackMetaVals =
    quotedCols.length > 0
      ? ", " + quotedCols.map(() => "?").join(", ")
      : "";

  await chunk.reduce<Promise<void>>(async (prev, row) => {
    await prev;
    const idExpr = row.useIntCast ? "CAST(? AS INTEGER)" : "?";
    const updateSql = hasDimsColumn
      ? `UPDATE ${target.table} SET ${target.vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${target.idColumn} = ${idExpr}`
      : `UPDATE ${target.table} SET ${target.vectorColumn} = ?${fallbackMetaSet} WHERE ${target.idColumn} = ${idExpr}`;
    const insertSql = hasDimsColumn
      ? `INSERT INTO ${target.table} (${target.idColumn}, ${target.vectorColumn}, dimensions${metadataCols}) VALUES (${idExpr}, ?, ?${fallbackMetaVals})`
      : `INSERT INTO ${target.table} (${target.idColumn}, ${target.vectorColumn}${metadataCols}) VALUES (${idExpr}, ?${fallbackMetaVals})`;
    const updateParams = hasDimsColumn
      ? [row.vectorJson, row.dims, ...row.metaVals, row.id]
      : [row.vectorJson, ...row.metaVals, row.id];
    const updateRes = await adapter.executeWriteQuery(updateSql, updateParams);
    if ((updateRes.rowsAffected ?? 0) === 0) {
      const insertParams = hasDimsColumn
        ? [row.id, row.vectorJson, row.dims, ...row.metaVals]
        : [row.id, row.vectorJson, ...row.metaVals];
      await adapter.executeWriteQuery(insertSql, insertParams);
    }
  }, Promise.resolve());
}

async function writeBatchGroup(
  adapter: SqliteAdapter,
  group: NormalizedBatchGroup,
  target: BatchStoreTargetInfo,
  hasDimsColumn: boolean,
): Promise<number> {
  const { quotedCols, rows } = group;
  const metadataCols = quotedCols.length > 0 ? ", " + quotedCols.join(", ") : "";
  const metadataUpdates =
    quotedCols.length > 0
      ? ", " + quotedCols.map((qCol) => `${qCol} = excluded.${qCol}`).join(", ")
      : "";
  const colsPerRow = (hasDimsColumn ? 3 : 2) + quotedCols.length;
  const maxRowsPerChunk = Math.max(1, Math.floor(900 / colsPerRow));
  const restPlaceholders = Array.from(
    { length: colsPerRow - 1 },
    () => "?",
  ).join(", ");

  const chunks: NormalizedBatchRow[][] = [];
  for (let offset = 0; offset < rows.length; offset += maxRowsPerChunk) {
    chunks.push(rows.slice(offset, offset + maxRowsPerChunk));
  }

  let stored = 0;
  await chunks.reduce<Promise<void>>(async (prev, chunk) => {
    await prev;
    const placeholders = chunk
      .map(
        (r) =>
          `(${r.useIntCast ? "CAST(? AS INTEGER)" : "?"}, ${restPlaceholders})`,
      )
      .join(", ");
    const chunkParams: unknown[] = [];
    for (const row of chunk) {
      chunkParams.push(row.id, row.vectorJson);
      if (hasDimsColumn) chunkParams.push(row.dims);
      chunkParams.push(...row.metaVals);
    }

    const sql = hasDimsColumn
      ? `INSERT INTO ${target.table} (${target.idColumn}, ${target.vectorColumn}, dimensions${metadataCols}) VALUES ${placeholders} ON CONFLICT(${target.idColumn}) DO UPDATE SET ${target.vectorColumn} = excluded.${target.vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
      : `INSERT INTO ${target.table} (${target.idColumn}, ${target.vectorColumn}${metadataCols}) VALUES ${placeholders} ON CONFLICT(${target.idColumn}) DO UPDATE SET ${target.vectorColumn} = excluded.${target.vectorColumn}${metadataUpdates}`;

    try {
      await adapter.executeWriteQuery(sql, chunkParams);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (
        !errMsg.includes(
          "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint",
        )
      ) {
        throw err;
      }
      await writeChunkFallbackRows(
        adapter,
        chunk,
        target,
        hasDimsColumn,
        quotedCols,
        metadataCols,
      );
    }
    stored += chunk.length;
  }, Promise.resolve());

  return stored;
}

let vectorBatchSavepointCounter = 0;

async function rollbackVectorBatchSafely(
  adapter: SqliteAdapter,
  inTxn: boolean,
  savepointName: string,
): Promise<void> {
  if (inTxn) {
    try {
      await adapter.executeWriteQuery("ROLLBACK;");
    } catch (rollbackErr: unknown) {
      logger.warning(
        `Failed to rollback vector batch transaction: ${redactString(rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr))}`,
        { module: "SQLITE", operation: "batchStore" },
      );
    }
    return;
  }
  if (savepointName !== "") {
    try {
      await adapter.executeWriteQuery(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    } catch (savepointErr: unknown) {
      logger.warning(
        `Failed to rollback vector batch savepoint '${savepointName}': ${redactString(savepointErr instanceof Error ? savepointErr.message : String(savepointErr))}`,
        { module: "SQLITE", operation: "batchStore" },
      );
    }
  }
}

export async function writeBatchGroupsTransactional(
  adapter: SqliteAdapter,
  groups: NormalizedBatchGroup[],
  target: BatchStoreTargetInfo,
  hasDimsColumn: boolean,
): Promise<number> {
  const isTxnSupported = adapter.getCapabilities().transactions;
  let inTxn = false;
  let savepointName = "";
  if (isTxnSupported) {
    try {
      await adapter.executeWriteQuery("BEGIN IMMEDIATE;");
      inTxn = true;
    } catch {
      // Already in an outer transaction — fall back to a SAVEPOINT for atomic rollback
      savepointName = `vec_batch_${String(Date.now())}_${String(++vectorBatchSavepointCounter)}`;
      await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
    }
  } else {
    savepointName = `vec_batch_${String(Date.now())}_${String(++vectorBatchSavepointCounter)}`;
    await adapter.executeWriteQuery(`SAVEPOINT ${savepointName}`);
  }

  let stored = 0;
  try {
    await groups.reduce<Promise<void>>(async (prev, group) => {
      await prev;
      stored += await writeBatchGroup(adapter, group, target, hasDimsColumn);
    }, Promise.resolve());

    if (inTxn) {
      await adapter.executeWriteQuery("COMMIT;");
    } else if (savepointName !== "") {
      await adapter.executeWriteQuery(`RELEASE SAVEPOINT ${savepointName}`);
    }
    return stored;
  } catch (error: unknown) {
    await rollbackVectorBatchSafely(adapter, inTxn, savepointName);
    throw error;
  }
}
