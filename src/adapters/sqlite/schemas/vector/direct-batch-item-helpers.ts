/**
 * Item Normalization & Coercion Helpers for Direct Vector Batch Store
 */

import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  BATCH_ITEM_ALIASES,
  stripUndefinedAliases,
} from "./batch-store-aliases.js";
import {
  hasBlankOrEmptyCanonicalOverride,
  hasInvalidDirectInputValue,
  hasUnsafeContainerKeys,
  parseDirectMetadataString,
  STRICT_DECIMAL_INT_RE,
} from "./direct-strict-guards.js";
import { INVALID_VECTOR_INPUT } from "./helpers-strict.js";

export const BATCH_TOP_ITEMS_KEYS = new Set([
  "items",
  "rows",
  "vectors",
  "data",
  "records",
  "entries",
  "batch",
]);

export const DIRECT_ITEM_BINARY_VECTOR_KEYS = new Set([
  "vector",
  "vec",
  "v",
  "embedding",
  "values",
]);

export function toDirectDictId(key: string): string | number {
  const trimmed = key.trim();
  if (trimmed === "" || !STRICT_DECIMAL_INT_RE.test(trimmed)) {
    return key;
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) {
    return key;
  }
  return Object.is(num, -0) ? 0 : num;
}

function normalizeDirectBatchItemMeta(
  metaVal: unknown,
  seen: WeakSet<object>,
): unknown {
  if (typeof metaVal === "string") {
    return parseDirectMetadataString(metaVal);
  }
  if (
    !isPlainZeroArgObject(metaVal) ||
    hasInvalidDirectInputValue(metaVal, {
      allowedBinaryKeys: new Set(),
      insideMetadata: true,
      seen,
    })
  ) {
    return INVALID_VECTOR_INPUT;
  }
  return metaVal;
}

export function coerceDirectBatchTupleItem(
  rawItem: readonly unknown[],
  seen: WeakSet<object>,
): unknown {
  if (hasUnsafeContainerKeys(rawItem, true)) {
    return INVALID_VECTOR_INPUT;
  }
  if (rawItem.length < 2 || rawItem.length > 3) {
    return rawItem;
  }
  for (let i = 0; i < rawItem.length; i++) {
    if (!(i in rawItem)) return INVALID_VECTOR_INPUT;
  }
  seen.add(rawItem);
  try {
    const idVal: unknown = rawItem[0];
    const vecVal: unknown = rawItem[1];
    const metaVal: unknown = rawItem.length === 3 ? rawItem[2] : undefined;
    if (
      hasInvalidDirectInputValue(idVal, { allowedBinaryKeys: new Set(), seen }) ||
      hasInvalidDirectInputValue(vecVal, {
        allowedBinaryKeys: new Set(),
        allowBinaryHere: true,
        seen,
      })
    ) {
      return INVALID_VECTOR_INPUT;
    }
    const normalizedMeta =
      metaVal !== undefined && metaVal !== null
        ? normalizeDirectBatchItemMeta(metaVal, seen)
        : undefined;
    if (normalizedMeta === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    return {
      id: idVal,
      vector: vecVal,
      ...(normalizedMeta !== undefined ? { metadata: normalizedMeta } : {}),
    };
  } finally {
    seen.delete(rawItem);
  }
}

export function coerceDirectBatchObjectItem(
  rawItem: Record<string, unknown>,
  seen: WeakSet<object>,
): unknown {
  if (
    hasBlankOrEmptyCanonicalOverride(rawItem, BATCH_ITEM_ALIASES, [
      "id",
      "vector",
      "metadata",
    ])
  ) {
    return INVALID_VECTOR_INPUT;
  }
  seen.add(rawItem);
  try {
    const moved = resolveAliasesMoved(rawItem, BATCH_ITEM_ALIASES);
    if (!isPlainZeroArgObject(moved)) return moved;
    const itemRecord = stripUndefinedAliases(moved, BATCH_ITEM_ALIASES);
    if ("metadata" in itemRecord) {
      const rawMeta = itemRecord["metadata"];
      if (rawMeta === null || rawMeta === undefined) {
        Reflect.deleteProperty(itemRecord, "metadata");
      } else {
        const normalizedMeta = normalizeDirectBatchItemMeta(rawMeta, seen);
        if (normalizedMeta === INVALID_VECTOR_INPUT) {
          return INVALID_VECTOR_INPUT;
        }
        itemRecord["metadata"] = normalizedMeta;
      }
    }
    for (const [k, v] of Object.entries(itemRecord)) {
      if (k === "metadata") continue;
      if (
        hasInvalidDirectInputValue(v, {
          allowedBinaryKeys: DIRECT_ITEM_BINARY_VECTOR_KEYS,
          allowBinaryHere: k === "vector",
          seen,
        })
      ) {
        return INVALID_VECTOR_INPUT;
      }
    }
    return itemRecord;
  } finally {
    seen.delete(rawItem);
  }
}
