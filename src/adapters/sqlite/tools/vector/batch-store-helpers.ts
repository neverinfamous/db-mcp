/**
 * Vector Batch Store Helpers
 *
 * Empty-target verification, metadata grouping, and transactional batch
 * UPSERT/fallback execution for `sqlite_vector_batch_store`.
 */

import {
  resolveVectorColumn,
  verifyVectorColumnsExist,
  assertMutableVectorTarget,
} from "./table-resolution.js";
import { validateDimensions } from "./dimensions.js";
import {
  tryResolveSwappedAttachedStoreTarget,
  normalizeVectorStoreId,
} from "./store-resolution.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { logger } from "../../../../utils/logger/index.js";
import { redactString } from "../../../../utils/redaction.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { normalizeBindValue } from "../core/bind-values.js";

export interface BatchStoreItemInput {
  id: string | number;
  vector: number[];
  metadata?: Record<string, unknown> | undefined;
}

export interface NormalizedBatchRow {
  id: string | number;
  useIntCast: boolean;
  vectorJson: string;
  dims: number;
  metaVals: unknown[];
}

export interface NormalizedBatchGroup {
  quotedCols: string[];
  rows: NormalizedBatchRow[];
}

export interface BatchStoreTargetInfo {
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
}

async function assertBatchTargetColumns(
  adapter: SqliteAdapter,
  target: BatchStoreTargetInfo,
): Promise<void> {
  await adapter.executeReadQuery(`SELECT 1 FROM ${target.table} LIMIT 0`, []);
  await verifyVectorColumnsExist(adapter, target.resolvedTable, [
    { rawCol: target.rawIdCol, allowRowid: true },
    { rawCol: target.rawVectorCol },
  ]);
}

async function resolveEmptyBatchFallbackTarget(
  adapter: SqliteAdapter,
  inputTable: string,
  current: BatchStoreTargetInfo,
  emptyErr: unknown,
): Promise<BatchStoreTargetInfo> {
  const emptyDims = await validateDimensions(
    adapter,
    inputTable,
    current.table,
    current.rawVectorCol,
    current.rawIdCol,
  );
  if (
    emptyDims.tableExists &&
    !emptyDims.idColExists &&
    emptyDims.vecColExists &&
    emptyDims.hasStandardVectorCol &&
    current.rawIdCol.toLowerCase() === "id" &&
    current.rawVectorCol.toLowerCase() !== "vector"
  ) {
    return {
      ...current,
      idColumn: current.vectorColumn,
      rawIdCol: current.rawVectorCol,
      vectorColumn: quoteSingleIdentifier("vector"),
      rawVectorCol: "vector",
    };
  }

  const swapped = await tryResolveSwappedAttachedStoreTarget(
    adapter,
    current.resolvedTable,
    current.rawIdCol,
    current.rawVectorCol,
  );
  if (!swapped) {
    if (emptyErr instanceof ResourceNotFoundError) throw emptyErr;
    throw new ResourceNotFoundError(
      `Table '${inputTable}' does not exist`,
      "TABLE_NOT_FOUND",
      { resourceType: "table", resourceName: inputTable },
    );
  }

  const nextTarget: BatchStoreTargetInfo = {
    resolvedTable: swapped.resolvedTable,
    table: swapped.resolvedTable.safeTable,
    idColumn: swapped.idColumn,
    vectorColumn: swapped.vectorColumn,
    rawIdCol: swapped.rawIdCol,
    rawVectorCol: swapped.rawVectorCol,
  };
  if (nextTarget.rawIdCol.toLowerCase() === nextTarget.rawVectorCol.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }
  return nextTarget;
}

export async function verifyEmptyBatchTarget(
  adapter: SqliteAdapter,
  inputTable: string,
  initial: BatchStoreTargetInfo,
  isCodeMode: boolean,
): Promise<void> {
  try {
    await assertBatchTargetColumns(adapter, initial);
  } catch (emptyErr: unknown) {
    if (!isCodeMode) {
      if (emptyErr instanceof ResourceNotFoundError) throw emptyErr;
      throw new ResourceNotFoundError(
        `Table '${inputTable}' does not exist`,
        "TABLE_NOT_FOUND",
        { resourceType: "table", resourceName: inputTable },
      );
    }

    const fallbackTarget = await resolveEmptyBatchFallbackTarget(
      adapter,
      inputTable,
      initial,
      emptyErr,
    );
    await assertMutableVectorTarget(adapter, fallbackTarget.resolvedTable, inputTable);
    await assertBatchTargetColumns(adapter, fallbackTarget);
  }
}

async function parseItemMetadataColumns(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  metadataEntries: [string, unknown][],
  coreCols: Set<string>,
  resolvedMetaColCache: Map<string, string>,
): Promise<{ lowerKey: string; quotedKey: string; bindVal: unknown }[]> {
  const seenMetaCols = new Set<string>();
  const parsedMeta: { lowerKey: string; quotedKey: string; bindVal: unknown }[] =
    [];

  await metadataEntries.reduce<Promise<void>>(async (prev, [key, rawVal]) => {
    await prev;
    let quotedKey = resolvedMetaColCache.get(key);
    if (quotedKey === undefined) {
      quotedKey = await resolveVectorColumn(adapter, resolvedTable, key);
      resolvedMetaColCache.set(key, quotedKey);
    }
    const lowerKey = unquoteIdentifier(quotedKey).toLowerCase();

    if (lowerKey === "_version") {
      throw new ValidationError(
        "Cannot manually update _version column in metadata. It is managed automatically by OCC triggers.",
        "INVALID_METADATA",
      );
    }
    if (coreCols.has(lowerKey)) {
      throw new ValidationError(
        `Metadata key '${key}' conflicts with core column`,
        "INVALID_METADATA",
      );
    }
    if (seenMetaCols.has(lowerKey)) {
      throw new ValidationError(
        `Duplicate metadata key '${key}' (case-insensitive conflict)`,
        "INVALID_METADATA",
      );
    }
    seenMetaCols.add(lowerKey);

    if (typeof rawVal === "number" && !Number.isFinite(rawVal)) {
      throw new ValidationError(
        `Invalid numeric value for metadata key '${key}': must be a finite number`,
        "VALIDATION_ERROR",
      );
    }
    if (rawVal instanceof Date && isNaN(rawVal.getTime())) {
      throw new ValidationError(
        `Invalid date value for metadata key '${key}'`,
        "VALIDATION_ERROR",
      );
    }
    parsedMeta.push({
      lowerKey,
      quotedKey,
      bindVal: normalizeBindValue(rawVal),
    });
  }, Promise.resolve());

  return parsedMeta;
}

export async function groupBatchStoreItems(
  adapter: SqliteAdapter,
  items: BatchStoreItemInput[],
  target: BatchStoreTargetInfo,
  hasAnyDimsColumn: boolean,
  idColType: string | undefined,
  isCodeMode: boolean,
): Promise<NormalizedBatchGroup[]> {
  const coreCols = new Set([
    ...(hasAnyDimsColumn ? ["dimensions"] : []),
    "rowid",
    "_rowid_",
    "oid",
    target.rawIdCol.toLowerCase(),
    target.rawVectorCol.toLowerCase(),
  ]);

  const groups: NormalizedBatchGroup[] = [];
  const groupIndexByKey = new Map<string, number>();
  const lastGroupIndexById = new Map<string, number>();
  const resolvedMetaColCache = new Map<string, string>();

  await items.reduce<Promise<void>>(async (prev, item) => {
    await prev;
    if (typeof item.id === "number" && !Number.isFinite(item.id)) {
      throw new ValidationError("id must be a finite number", "VALIDATION_ERROR");
    }
    const metadataEntries = item.metadata
      ? Object.entries(item.metadata).filter(([, v]) => v !== undefined)
      : [];
    const parsedMeta = await parseItemMetadataColumns(
      adapter,
      target.resolvedTable,
      metadataEntries,
      coreCols,
      resolvedMetaColCache,
    );

    parsedMeta.sort((a, b) => a.lowerKey.localeCompare(b.lowerKey));
    const groupKey = JSON.stringify(parsedMeta.map((m) => m.lowerKey));
    const { bindId, useIntCast } = normalizeVectorStoreId(
      item.id,
      idColType,
      isCodeMode,
    );
    const idKey = String(bindId);
    const minGroupIdx = lastGroupIndexById.get(idKey) ?? 0;
    const existingIdx = groupIndexByKey.get(groupKey);
    let targetIdx: number;
    if (existingIdx !== undefined && existingIdx >= minGroupIdx) {
      targetIdx = existingIdx;
    } else {
      targetIdx = groups.length;
      groups.push({
        quotedCols: parsedMeta.map((m) => m.quotedKey),
        rows: [],
      });
      groupIndexByKey.set(groupKey, targetIdx);
    }
    lastGroupIndexById.set(idKey, targetIdx);
    groups[targetIdx]?.rows.push({
      id: bindId,
      useIntCast,
      vectorJson: JSON.stringify(item.vector),
      dims: item.vector.length,
      metaVals: parsedMeta.map((m) => m.bindVal),
    });
  }, Promise.resolve());

  if (resolvedMetaColCache.size > 0) {
    await verifyVectorColumnsExist(
      adapter,
      target.resolvedTable,
      Array.from(resolvedMetaColCache.values(), (qCol) => ({
        rawCol: unquoteIdentifier(qCol),
      })),
    );
  }
  return groups;
}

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
      await writeChunkFallbackRows(adapter, chunk, target, hasDimsColumn, quotedCols, metadataCols);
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
