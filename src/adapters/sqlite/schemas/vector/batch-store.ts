/**
 * Vector Batch Store Input Schema and Helpers
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import {
  coerceArray,
  coerceNumberArray,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  coerceVectorId,
  coerceVectorMetadata,
  toSafeIdNum,
} from "./helpers-id-meta.js";
import { unwrapVectorTupleOrMapParams } from "./create-and-store.js";

const BATCH_ITEM_ALIASES: Record<string, string> = {
  rowId: "id",
  row_id: "id",
  pk: "id",
  primaryKey: "id",
  primary_key: "id",
  vectorId: "id",
  vector_id: "id",
  key: "id",
  vec: "vector",
  v: "vector",
  embedding: "vector",
  values: "vector",
  meta: "metadata",
  data: "metadata",
  extra: "metadata",
  attributes: "metadata",
  properties: "metadata",
};

const coerceBatchStoreItem = (item: unknown): unknown => {
  let candidate = item;
  if (typeof candidate === "string") {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") {
        candidate = parsed;
      }
    } catch {
      /* ignore */
    }
  }
  if (
    candidate instanceof Set ||
    Object.prototype.toString.call(candidate) === "[object Set]"
  ) {
    candidate = Array.from(candidate as Iterable<unknown>);
  } else if (
    candidate instanceof Map ||
    Object.prototype.toString.call(candidate) === "[object Map]"
  ) {
    candidate = Object.fromEntries(
      (candidate as Map<unknown, unknown>).entries(),
    );
  }
  if (
    Array.isArray(candidate) &&
    candidate.length >= 2 &&
    candidate.length <= 3
  ) {
    const tupleItem: Record<string, unknown> = {
      id: candidate[0],
      vector: candidate[1],
    };
    if (candidate[2] !== undefined) {
      tupleItem["metadata"] = candidate[2];
    }
    return tupleItem;
  }
  return resolveAliases(candidate, BATCH_ITEM_ALIASES);
};

const isPlainItemObject = (v: unknown): v is Record<string, unknown> =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !(v instanceof Set) &&
  Object.prototype.toString.call(v) !== "[object Set]" &&
  !(v instanceof Map) &&
  Object.prototype.toString.call(v) !== "[object Map]" &&
  !isNumericTypedArray(v) &&
  !isBigIntTypedArray(v) &&
  !isBinaryBufferOrView(v);

const isSingleTupleBatchItem = (val: unknown): boolean =>
  Array.isArray(val) &&
  (val.length === 2 || val.length === 3) &&
  (typeof val[0] === "number" ||
    typeof val[0] === "bigint" ||
    (typeof val[0] === "string" &&
      !val[0].trim().startsWith("{") &&
      !val[0].trim().startsWith("["))) &&
  isVectorLikeValue(val[1]) &&
  (val.length === 2 || isPlainItemObject(val[2]) || val[2] === undefined);

const expandDictionaryItemObject = (
  target: Record<string, unknown>,
): Record<string, unknown>[] | null => {
  const aliased = resolveAliases(target, BATCH_ITEM_ALIASES) as Record<
    string,
    unknown
  >;
  if ("id" in aliased || "vector" in aliased) {
    return null;
  }
  const entries = Object.entries(target);
  if (
    entries.length > 0 &&
    entries.every(([, v]) => {
      if (isVectorLikeValue(v)) return true;
      if (!isPlainItemObject(v)) return false;
      const aliasedV = resolveAliases(v, BATCH_ITEM_ALIASES);
      return (
        isPlainItemObject(aliasedV) &&
        ("vector" in aliasedV || "id" in aliasedV)
      );
    })
  ) {
    return entries.map(([k, v]) =>
      isPlainItemObject(v) && !isVectorLikeValue(v)
        ? { id: toSafeIdNum(k), ...v }
        : { id: toSafeIdNum(k), vector: v },
    );
  }
  return null;
};

export const coerceBatchStoreItems = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (isSingleTupleBatchItem(val)) {
      return [val];
    }
    return (val as unknown[]).flatMap((item): unknown[] => {
      if (isPlainItemObject(item)) {
        const expanded = expandDictionaryItemObject(item);
        if (expanded !== null) {
          return expanded;
        }
      }
      return [item];
    });
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return coerceBatchStoreItems(Array.from(val as Iterable<unknown>));
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Array.from(
      (val as Map<unknown, unknown>).entries(),
      ([k, v]): Record<string, unknown> =>
        isPlainItemObject(v) ? { id: k, ...v } : { id: k, vector: v },
    );
  }
  let target = val;
  if (typeof target === "string") {
    try {
      const parsed: unknown = JSON.parse(target);
      if (Array.isArray(parsed)) return coerceBatchStoreItems(parsed);
      if (parsed !== null && typeof parsed === "object") {
        target = parsed;
      }
    } catch {
      /* ignore */
    }
    if (typeof target === "string") {
      return coerceArray(target);
    }
  }
  if (isPlainItemObject(target)) {
    const aliased = resolveAliases(target, BATCH_ITEM_ALIASES) as Record<
      string,
      unknown
    >;
    if ("id" in aliased || "vector" in aliased) {
      return [aliased];
    }
    const expanded = expandDictionaryItemObject(target);
    if (expanded !== null) {
      return expanded;
    }
  }
  return coerceArray(target);
};

const VECTOR_BATCH_STORE_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  vectorCol: "vectorColumn",
  vector_column: "vectorColumn",
  vecCol: "vectorColumn",
  vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn",
  embedding_column: "vectorColumn",
  embeddingCol: "vectorColumn",
  embedding_col: "vectorColumn",
  vecColumn: "vectorColumn",
  vec_column: "vectorColumn",
  column: "vectorColumn",
  col: "vectorColumn",
  rows: "items",
  vectors: "items",
  data: "items",
  records: "items",
  entries: "items",
  batch: "items",
};

export const normalizeBatchStoreInput = (val: unknown): unknown => {
  const scoped = resolveAliases(
    applyVectorTableScope(
      resolveAliases(
        unwrapVectorTupleOrMapParams(
          resolveAliases(val, VECTOR_BATCH_STORE_ALIASES),
          "batchStore",
          "table",
        ),
        VECTOR_BATCH_STORE_ALIASES,
      ),
    ),
    VECTOR_BATCH_STORE_ALIASES,
  );
  if (!isPlainItemObject(scoped)) {
    return scoped;
  }
  const obj = { ...scoped };
  if (obj["items"] === undefined) {
    const itemCandidate = resolveAliases(obj, BATCH_ITEM_ALIASES) as Record<
      string,
      unknown
    >;
    if (
      itemCandidate["id"] !== undefined &&
      itemCandidate["vector"] !== undefined
    ) {
      const singleItem: Record<string, unknown> = {
        id: itemCandidate["id"],
        vector: itemCandidate["vector"],
      };
      if (itemCandidate["metadata"] !== undefined) {
        singleItem["metadata"] = itemCandidate["metadata"];
      }
      obj["items"] = [singleItem];
    } else {
      const reservedTopKeys = new Set([
        "table",
        "idColumn",
        "vectorColumn",
        "schema",
      ]);
      const dictCandidate = Object.fromEntries(
        Object.entries(obj).filter(([k]) => !reservedTopKeys.has(k)),
      );
      const expanded = expandDictionaryItemObject(dictCandidate);
      if (expanded !== null) {
        obj["items"] = expanded;
      }
    }
  }
  return obj;
};

export const VectorBatchStoreSchema = z.preprocess(
  normalizeBatchStoreInput,
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    items: z.preprocess(
      coerceBatchStoreItems,
      z.array(
        z.preprocess(
          coerceBatchStoreItem,
          z.object({
            id: z.preprocess(
              coerceVectorId,
              z.union([z.string(), z.number()]).describe("Row identifier"),
            ),
            vector: z
              .preprocess(
                coerceNumberArray,
                z
                  .array(z.number())
                  .min(1)
                  .describe("Vector data as array of numbers"),
              )
              .describe("Vector data"),
            metadata: z.preprocess(
              coerceVectorMetadata,
              z
                .record(z.string(), z.unknown())
                .optional()
                .describe("Additional columns to store"),
            ),
          }),
        ),
      ),
    ).describe("Array of items to store"),
  }),
);

export type VectorBatchStoreInput = z.infer<typeof VectorBatchStoreSchema>;
