/**
 * Strict Container, Alias & Binary Validation Helpers for Vector Batch Store
 *
 * [BOUNDARY] Enforces uniform strict rejection of non-plain JS objects,
 * dirty containers, Symbol keys, own `__proto__`, conflicting aliases, and
 * misplaced TypedArrays/binary objects for vector batch store inputs.
 */

import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  BATCH_ITEM_ALIASES,
  BATCH_ITEM_CANONICAL_KEYS,
  hasInvalidBatchStructure,
  RESERVED_BATCH_TOP_KEYS,
  stripUndefinedAliases,
  tryParseJsonStructured,
  VECTOR_BATCH_STORE_ALIASES,
} from "./batch-store-aliases.js";
import {
  coerceArray,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isMapInstance,
  isNumericTypedArray,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  coerceVectorMetadata,
  toSafeIdNum,
} from "./helpers-id-meta.js";
import {
  cleanupStrictVectorRecord,
  hasBlankCanonicalOverride,
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

export { VECTOR_BATCH_STORE_ALIASES };

// [INVARIANT]: Single-walk guards — normalizeBatchStoreInput marks normalized items/records to prevent O(N) re-walks in field preprocessors.
const verifiedBatchStoreItems = new WeakSet<readonly unknown[]>();
const verifiedBatchStoreItemRecords = new WeakSet();

function hasUncheckedBatchStructure(prev: unknown, next: unknown): boolean {
  if (isVectorTypedArrayOrBinary(next)) {
    return true;
  }
  if (typeof next !== "object" || next === null) {
    return false;
  }
  const prevItems = isPlainZeroArgObject(prev) ? prev["items"] : undefined;
  const nextItems = isPlainZeroArgObject(next) ? next["items"] : undefined;
  if (prevItems !== undefined && nextItems === prevItems) {
    return false;
  }
  return hasInvalidBatchStructure(next);
}

const isPlainItemObject = (v: unknown): v is Record<string, unknown> =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !isVectorSetInstance(v) &&
  !isMapInstance(v) &&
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
  const aliased = resolveAliasesMoved(target, BATCH_ITEM_ALIASES);
  if (
    isPlainZeroArgObject(aliased) &&
    ("id" in aliased || "vector" in aliased)
  ) {
    return null;
  }
  const entries = Object.entries(target);
  if (
    entries.length > 0 &&
    entries.every(([, v]) => {
      if (isVectorLikeValue(v)) return true;
      if (!isPlainItemObject(v)) return false;
      const aliasedV = resolveAliasesMoved(v, BATCH_ITEM_ALIASES);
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

/** Coerce and strictly validate an individual batch item entry. */
export const coerceBatchStoreItem = (item: unknown): unknown => {
  if (
    typeof item === "object" &&
    item !== null &&
    verifiedBatchStoreItemRecords.has(item)
  ) {
    return item;
  }
  let candidate = item;
  if (typeof candidate === "string") {
    const parsed = tryParseJsonStructured(candidate);
    if (parsed !== candidate && typeof parsed === "object" && parsed !== null) {
      if (hasInvalidBatchStructure(parsed)) {
        return INVALID_VECTOR_INPUT;
      }
      candidate = parsed;
    }
  }
  if (isVectorSetInstance(candidate)) {
    candidate = Array.from(candidate);
  } else if (isMapInstance(candidate)) {
    candidate = Object.fromEntries(candidate.entries());
  }
  let itemRecord: Record<string, unknown> | undefined;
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
    itemRecord = tupleItem;
  } else if (isPlainZeroArgObject(candidate)) {
    if (hasBlankCanonicalOverride(candidate, BATCH_ITEM_ALIASES)) {
      return INVALID_VECTOR_INPUT;
    }
    const moved = resolveAliasesMoved(candidate, BATCH_ITEM_ALIASES);
    if (isPlainZeroArgObject(moved)) {
      itemRecord = stripUndefinedAliases(moved, BATCH_ITEM_ALIASES);
    }
  }
  if (itemRecord === undefined) {
    return hasInvalidBatchStructure(candidate) ? INVALID_VECTOR_INPUT : candidate;
  }
  if (typeof itemRecord["metadata"] === "string") {
    const parsedMeta = coerceVectorMetadata(itemRecord["metadata"]);
    if (
      typeof parsedMeta === "object" &&
      parsedMeta !== null &&
      hasInvalidVectorInputValue({ metadata: parsedMeta })
    ) {
      return INVALID_VECTOR_INPUT;
    }
    itemRecord["metadata"] = parsedMeta;
  }
  for (const [k, v] of Object.entries(itemRecord)) {
    if (k === "id" || k === "vector") {
      if (hasInvalidVectorInputValue(v, { allowBinaryAtCurrentNode: true })) {
        return INVALID_VECTOR_INPUT;
      }
    } else if (k === "metadata") {
      if (hasInvalidVectorInputValue({ metadata: v })) {
        return INVALID_VECTOR_INPUT;
      }
    } else if (hasInvalidVectorInputValue(v)) {
      return INVALID_VECTOR_INPUT;
    }
  }
  return itemRecord;
};

/** Coerce container/JSON/Map/Set/tuple/dict representations of `items`. */
export const coerceBatchStoreItems = (val: unknown): unknown => {
  if (Array.isArray(val) && verifiedBatchStoreItems.has(val)) {
    return val;
  }
  if (isVectorTypedArrayOrBinary(val)) {
    return INVALID_VECTOR_INPUT;
  }
  if (Array.isArray(val)) {
    if (isSingleTupleBatchItem(val)) {
      return [val];
    }
    return val.flatMap((item): unknown[] => {
      if (isPlainItemObject(item)) {
        const expanded = expandDictionaryItemObject(item);
        if (expanded !== null) {
          return expanded;
        }
      }
      return [item];
    });
  }
  if (isVectorSetInstance(val)) {
    return coerceBatchStoreItems(Array.from(val));
  }
  if (isMapInstance(val)) {
    return Array.from(val.entries(), ([k, v]): Record<string, unknown> =>
      isPlainItemObject(v) ? { id: k, ...v } : { id: k, vector: v },
    );
  }
  let target = val;
  if (typeof target === "string") {
    const parsed = tryParseJsonStructured(target);
    if (parsed !== target && typeof parsed === "object" && parsed !== null) {
      if (hasInvalidBatchStructure(parsed)) {
        return INVALID_VECTOR_INPUT;
      }
      if (Array.isArray(parsed)) {
        return coerceBatchStoreItems(parsed);
      }
      target = parsed;
    }
    if (typeof target === "string") {
      return coerceArray(target);
    }
  }
  if (isPlainItemObject(target)) {
    const aliased = resolveAliasesMoved(target, BATCH_ITEM_ALIASES);
    if (
      isPlainZeroArgObject(aliased) &&
      ("id" in aliased || "vector" in aliased)
    ) {
      return [aliased];
    }
    const expanded = expandDictionaryItemObject(target);
    if (expanded !== null) {
      return expanded;
    }
  }
  return coerceArray(target);
};

function synthesizeTopLevelBatchItems(obj: Record<string, unknown>): void {
  if (obj["items"] !== undefined) {
    return;
  }
  const nonReservedEntries = Object.entries(obj).filter(
    ([k]) => !RESERVED_BATCH_TOP_KEYS.has(k),
  );
  if (nonReservedEntries.length === 0) {
    return;
  }
  const nonReserved = Object.fromEntries(nonReservedEntries);
  const itemMoved = resolveAliasesMoved(nonReserved, BATCH_ITEM_ALIASES);
  if (
    isPlainZeroArgObject(itemMoved) &&
    itemMoved["id"] !== undefined &&
    itemMoved["vector"] !== undefined
  ) {
    const normalizedFlat = stripUndefinedAliases(itemMoved, BATCH_ITEM_ALIASES);
    const singleItem: Record<string, unknown> = {
      id: normalizedFlat["id"],
      vector: normalizedFlat["vector"],
    };
    if (normalizedFlat["metadata"] !== undefined) {
      singleItem["metadata"] = normalizedFlat["metadata"];
    }
    for (const [k] of nonReservedEntries) {
      Reflect.deleteProperty(obj, k);
    }
    for (const [k, v] of Object.entries(normalizedFlat)) {
      if (!BATCH_ITEM_CANONICAL_KEYS.has(k)) {
        obj[k] = v;
      }
    }
    obj["items"] = [singleItem];
    return;
  }
  const expanded = expandDictionaryItemObject(nonReserved);
  if (expanded !== null) {
    for (const [k] of nonReservedEntries) {
      Reflect.deleteProperty(obj, k);
    }
    obj["items"] = expanded;
  }
}

/**
 * Full strict preprocessor for `VectorBatchStoreValidationSchema`: enforces structural
 * safety, unwraps tuples/Maps/Sets/JSON, resolves and cleans aliases, synthesizes
 * top-level single/dictionary items without hiding extra unknown keys, and validates items.
 */
export const normalizeBatchStoreInput = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  const candidate = tryParseJsonStructured(val);
  if (
    isVectorTypedArrayOrBinary(candidate) ||
    hasBlankCanonicalOverride(candidate, VECTOR_BATCH_STORE_ALIASES) ||
    (typeof candidate === "object" &&
      candidate !== null &&
      hasInvalidBatchStructure(candidate))
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const movedInitial = resolveAliasesMoved(candidate, VECTOR_BATCH_STORE_ALIASES);
  const unwrapped = unwrapVectorTupleOrMapParams(
    movedInitial,
    "batchStore",
    "table",
  );
  if (hasBlankCanonicalOverride(unwrapped, VECTOR_BATCH_STORE_ALIASES)) {
    return INVALID_VECTOR_INPUT;
  }
  const movedAfter = resolveAliasesMoved(unwrapped, VECTOR_BATCH_STORE_ALIASES);
  if (hasUncheckedBatchStructure(candidate, movedAfter)) {
    return INVALID_VECTOR_INPUT;
  }

  const scoped = applyVectorTableScope(movedAfter, isCodeMode);
  const movedFinal = resolveAliasesMoved(scoped, VECTOR_BATCH_STORE_ALIASES);
  if (hasUncheckedBatchStructure(movedAfter, movedFinal)) {
    return INVALID_VECTOR_INPUT;
  }

  const cleaned = cleanupStrictVectorRecord(
    movedFinal,
    VECTOR_BATCH_STORE_ALIASES,
  );
  if (!isPlainZeroArgObject(cleaned)) {
    return cleaned;
  }

  const obj = Object.fromEntries(Object.entries(cleaned));
  if (isCodeMode) {
    synthesizeTopLevelBatchItems(obj);
  }

  for (const [k, v] of Object.entries(obj)) {
    if (k === "items") continue;
    if (hasInvalidVectorInputValue(v)) {
      return INVALID_VECTOR_INPUT;
    }
  }

  if (obj["items"] === undefined) {
    return obj;
  }

  const coercedItems = coerceBatchStoreItems(obj["items"]);
  if (coercedItems === INVALID_VECTOR_INPUT) {
    return INVALID_VECTOR_INPUT;
  }
  if (!Array.isArray(coercedItems)) {
    obj["items"] = coercedItems;
    return obj;
  }

  const normalizedItems = coercedItems.map(coerceBatchStoreItem);
  if (normalizedItems.includes(INVALID_VECTOR_INPUT)) {
    return INVALID_VECTOR_INPUT;
  }
  for (const item of normalizedItems) {
    if (typeof item === "object" && item !== null) {
      verifiedBatchStoreItemRecords.add(item);
    }
  }
  verifiedBatchStoreItems.add(normalizedItems);
  obj["items"] = normalizedItems;
  return obj;
};
