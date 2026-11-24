/**
 * Direct MCP Validation Schema for `sqlite_vector_batch_store`
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  BATCH_ITEM_ALIASES,
  VECTOR_BATCH_STORE_ALIASES,
} from "./batch-store-aliases.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import { isMapInstance } from "./helpers-coercion.js";
import {
  applyDirectLiteralTableScope,
  coerceDirectScalarId,
  coerceDirectVectorValues,
  hasBlankOrEmptyCanonicalOverride,
  hasInvalidDirectInputValue,
  hasUnsafeContainerKeys,
  hasUnsafePlainKeys,
} from "./direct-strict-guards.js";
import {
  BATCH_TOP_ITEMS_KEYS,
  DIRECT_ITEM_BINARY_VECTOR_KEYS,
  coerceDirectBatchObjectItem,
  coerceDirectBatchTupleItem,
  toDirectDictId,
} from "./direct-batch-item-helpers.js";

function coerceDirectBatchItem(
  rawItem: unknown,
  seen: WeakSet<object>,
  fromJson = false,
): unknown {
  if (typeof rawItem === "string") {
    if (fromJson) return INVALID_VECTOR_INPUT;
    const trimmed = rawItem.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceDirectBatchItem(parsed, seen, true);
      } catch {
        return rawItem;
      }
    }
    return rawItem;
  }
  if (
    rawItem === null ||
    typeof rawItem !== "object" ||
    isVectorSetInstance(rawItem) ||
    isMapInstance(rawItem) ||
    isVectorTypedArrayOrBinary(rawItem) ||
    seen.has(rawItem)
  ) {
    return typeof rawItem === "object" && rawItem !== null
      ? INVALID_VECTOR_INPUT
      : rawItem;
  }
  if (Array.isArray(rawItem)) {
    return coerceDirectBatchTupleItem(rawItem, seen);
  }
  if (!isPlainZeroArgObject(rawItem) || hasUnsafePlainKeys(rawItem)) {
    return INVALID_VECTOR_INPUT;
  }
  return coerceDirectBatchObjectItem(rawItem, seen);
}

function coerceDirectBatchDictItems(
  rawItems: Record<string, unknown>,
  entries: [string, unknown][],
  seen: WeakSet<object>,
): unknown {
  seen.add(rawItems);
  try {
    const expanded: unknown[] = [];
    for (const [k, v] of entries) {
      const dictId = toDirectDictId(k);
      if (isPlainZeroArgObject(v)) {
        const coerced = coerceDirectBatchItem({ id: dictId, ...v }, seen);
        if (coerced === INVALID_VECTOR_INPUT) {
          return INVALID_VECTOR_INPUT;
        }
        expanded.push(coerced);
      } else {
        if (
          hasInvalidDirectInputValue(v, {
            allowedBinaryKeys: new Set(),
            allowBinaryHere: true,
            seen,
          })
        ) {
          return INVALID_VECTOR_INPUT;
        }
        expanded.push({ id: dictId, vector: v });
      }
    }
    return expanded;
  } finally {
    seen.delete(rawItems);
  }
}

function coerceDirectBatchItems(
  rawItems: unknown,
  seen: WeakSet<object>,
  fromJson = false,
): unknown {
  if (typeof rawItems === "string") {
    if (fromJson) return INVALID_VECTOR_INPUT;
    const trimmed = rawItems.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceDirectBatchItems(parsed, seen, true);
      } catch {
        return rawItems;
      }
    }
    return rawItems;
  }
  if (
    rawItems === null ||
    typeof rawItems !== "object" ||
    isVectorSetInstance(rawItems) ||
    isMapInstance(rawItems) ||
    isVectorTypedArrayOrBinary(rawItems) ||
    seen.has(rawItems)
  ) {
    return typeof rawItems === "object" && rawItems !== null
      ? INVALID_VECTOR_INPUT
      : rawItems;
  }
  if (Array.isArray(rawItems)) {
    if (hasUnsafeContainerKeys(rawItems, true)) {
      return INVALID_VECTOR_INPUT;
    }
    for (let i = 0; i < rawItems.length; i++) {
      if (!(i in rawItems)) return INVALID_VECTOR_INPUT;
    }
    seen.add(rawItems);
    try {
      const coerced: unknown[] = [];
      for (const item of rawItems) {
        const nextItem = coerceDirectBatchItem(item, seen);
        if (nextItem === INVALID_VECTOR_INPUT) {
          return INVALID_VECTOR_INPUT;
        }
        coerced.push(nextItem);
      }
      return coerced;
    } finally {
      seen.delete(rawItems);
    }
  }
  if (!isPlainZeroArgObject(rawItems) || hasUnsafePlainKeys(rawItems)) {
    return INVALID_VECTOR_INPUT;
  }
  const aliased = resolveAliasesMoved(rawItems, BATCH_ITEM_ALIASES);
  if (
    isPlainZeroArgObject(aliased) &&
    ("id" in aliased || "vector" in aliased)
  ) {
    return INVALID_VECTOR_INPUT;
  }
  const entries = Object.entries(rawItems);
  if (entries.length === 0) {
    return INVALID_VECTOR_INPUT;
  }
  return coerceDirectBatchDictItems(rawItems, entries, seen);
}

function preprocessDirectBatchStoreParams(val: unknown): unknown {
  if (
    typeof val === "function" ||
    typeof val === "symbol" ||
    isVectorTypedArrayOrBinary(val)
  ) {
    return INVALID_VECTOR_INPUT;
  }
  if (!isPlainZeroArgObject(val)) {
    if (
      typeof val === "object" &&
      val !== null &&
      !Array.isArray(val) &&
      !isVectorSetInstance(val) &&
      !isMapInstance(val)
    ) {
      return INVALID_VECTOR_INPUT;
    }
    return val;
  }
  if (
    hasUnsafePlainKeys(val) ||
    hasBlankOrEmptyCanonicalOverride(val, VECTOR_BATCH_STORE_ALIASES, [
      "table",
      "schema",
      "idColumn",
      "vectorColumn",
      "items",
    ])
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const seen = new WeakSet([val]);
  try {
    for (const [k, v] of Object.entries(val)) {
      if (BATCH_TOP_ITEMS_KEYS.has(k)) continue;
      if (
        hasInvalidDirectInputValue(v, { allowedBinaryKeys: new Set(), seen })
      ) {
        return INVALID_VECTOR_INPUT;
      }
    }

    const moved = resolveAliasesMoved(val, VECTOR_BATCH_STORE_ALIASES);
    if (!isPlainZeroArgObject(moved)) return moved;

    const scoped = applyDirectLiteralTableScope(moved, "table");
    const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_BATCH_STORE_ALIASES);
    if (!isPlainZeroArgObject(cleaned)) return cleaned;

    const out = Object.fromEntries(Object.entries(cleaned));
    for (const [k, v] of Object.entries(out)) {
      if (k === "items") continue;
      if (
        hasInvalidDirectInputValue(v, {
          allowedBinaryKeys: DIRECT_ITEM_BINARY_VECTOR_KEYS,
          seen,
        })
      ) {
        return INVALID_VECTOR_INPUT;
      }
    }

    if (out["items"] !== undefined) {
      const coercedItems = coerceDirectBatchItems(out["items"], seen);
      if (coercedItems === INVALID_VECTOR_INPUT) {
        return INVALID_VECTOR_INPUT;
      }
      out["items"] = coercedItems;
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

export const VectorBatchStoreDirectItemPostSchema = z
  .object({
    id: z.preprocess(
      coerceDirectScalarId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z.preprocess(
      coerceDirectVectorValues,
      z.array(z.number()).min(1).describe("Vector data as array of numbers"),
    ),
    metadata: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Additional columns to store"),
  })
  .strict();

export const VectorBatchStoreDirectPostPreprocessSchema = z
  .object({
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
    items: z
      .array(VectorBatchStoreDirectItemPostSchema)
      .describe("Array of items to store"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_batch_store`. */
export const VectorBatchStoreDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectBatchStoreParams,
    INVALID_VECTOR_INPUT,
    VectorBatchStoreDirectPostPreprocessSchema,
  );
