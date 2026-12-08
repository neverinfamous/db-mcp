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
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { normalizeBindValue } from "../core/bind-values.js";

export { writeBatchGroupsTransactional } from "./batch-store-write.js";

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

function parseItemMetadataColumnsSync(
  metadataEntries: [string, unknown][],
  coreCols: Set<string>,
  resolvedMetaColCache: ReadonlyMap<string, string>,
): { lowerKey: string; quotedKey: string; bindVal: unknown }[] {
  const seenMetaCols = new Set<string>();
  const parsedMeta: { lowerKey: string; quotedKey: string; bindVal: unknown }[] =
    [];

  for (const [key, rawVal] of metadataEntries) {
    const quotedKey =
      resolvedMetaColCache.get(key) ?? quoteSingleIdentifier(key);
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
  }

  return parsedMeta;
}

async function resolveBatchMetadataColumns(
  adapter: SqliteAdapter,
  resolvedTable: BatchStoreTargetInfo["resolvedTable"],
  items: BatchStoreItemInput[],
): Promise<Map<string, string>> {
  const uniqueMetaKeys = new Set<string>();
  for (const item of items) {
    if (!item.metadata) continue;
    for (const [k, v] of Object.entries(item.metadata)) {
      if (v !== undefined) uniqueMetaKeys.add(k);
    }
  }
  const resolvedMetaColCache = new Map<string, string>();
  if (uniqueMetaKeys.size > 0) {
    await Promise.all(
      Array.from(uniqueMetaKeys, async (key) => {
        const quoted = await resolveVectorColumn(adapter, resolvedTable, key);
        resolvedMetaColCache.set(key, quoted);
      }),
    );
  }
  return resolvedMetaColCache;
}

function compareLowerKey(a: { lowerKey: string }, b: { lowerKey: string }): number {
  if (a.lowerKey < b.lowerKey) return -1;
  return a.lowerKey > b.lowerKey ? 1 : 0;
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

  const resolvedMetaColCache = await resolveBatchMetadataColumns(
    adapter,
    target.resolvedTable,
    items,
  );

  const groups: NormalizedBatchGroup[] = [];
  const groupIndexByKey = new Map<string, number>();
  const lastGroupIndexById = new Map<string, number>();

  for (const item of items) {
    if (typeof item.id === "number" && !Number.isFinite(item.id)) {
      throw new ValidationError("id must be a finite number", "VALIDATION_ERROR");
    }
    const metadataEntries = item.metadata
      ? Object.entries(item.metadata).filter(([, v]) => v !== undefined)
      : [];
    const parsedMeta = parseItemMetadataColumnsSync(
      metadataEntries,
      coreCols,
      resolvedMetaColCache,
    );

    parsedMeta.sort(compareLowerKey);
    const groupKey = parsedMeta
      .map((m) => `${String(m.lowerKey.length)}:${m.lowerKey}`)
      .join("|");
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
  }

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
