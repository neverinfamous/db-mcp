/**
 * Vector Distance Strict Normalization Helpers (Part 6)
 * Extracted from distance-schema.ts to keep every vector schema module under 500 lines.
 */

import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import { isMapInstance } from "./helpers-coercion.js";
import {
  INVALID_VECTOR_INPUT,
  hasInvalidVectorInputValue,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import {
  VECTOR_DISTANCE_ALIASES,
  extractVectorPairTuple,
  fillSingleFallbackVectorKey,
  isMetricLikeValue,
  mapToSafeDistanceRecord,
  unpackDistanceSequence,
} from "./distance-helpers.js";
import {
  buildNextSequenceDistanceInput,
  collectUnconsumedExtraKeys,
  finalizeDistanceTupleAndWrappedVectors,
  hasBlankOrEmptyCanonicalDistanceOverride,
  mergeDistanceMixedSlotOptions,
  unwrapSingleWrappedRecordInput,
} from "./distance-normalize-helpers.js";

export const DISTANCE_ALLOWED_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector1",
  "vector2",
  "vectors",
  "vector",
  "vec",
  "embedding",
  "values",
  "normalized",
  ...Object.keys(VECTOR_DISTANCE_ALIASES).filter(
    (k) => VECTOR_DISTANCE_ALIASES[k] !== "metric",
  ),
]);

const UNSAFE_DISTANCE_MAP_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Recursively reject Map instances with non-string or unsafe prototype keys inside
 * raw or partially normalized distance inputs.
 */
export const hasInvalidDistanceMapKeys = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val)) {
    return val.some((item) => hasInvalidDistanceMapKeys(item));
  }
  if (isVectorSetInstance(val)) {
    for (const item of val) {
      if (hasInvalidDistanceMapKeys(item)) {
        return true;
      }
    }
    return false;
  }
  if (isMapInstance(val)) {
    for (const [k, v] of val) {
      if (typeof k !== "string" || UNSAFE_DISTANCE_MAP_KEYS.has(k)) {
        return true;
      }
      if (hasInvalidDistanceMapKeys(v)) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val)) {
    for (const v of Object.values(val)) {
      if (hasInvalidDistanceMapKeys(v)) {
        return true;
      }
    }
  }
  return false;
};

/**
 * Strict raw pre-check rejecting functions, symbols, top-level binary objects,
 * non-plain objects, dirty containers, `Symbol` keys, `"__proto__"`, and invalid Map keys.
 */
export const hasInvalidDistanceRawValue = (val: unknown): boolean => {
  if (typeof val === "function" || typeof val === "symbol") {
    return true;
  }
  if (isVectorTypedArrayOrBinary(val)) {
    return true;
  }
  if (typeof val === "object" && val !== null) {
    return (
      hasInvalidVectorInputValue(val, {
        allowedBinaryKeys: DISTANCE_ALLOWED_BINARY_KEYS,
        allowTupleBinary: true,
      }) || hasInvalidDistanceMapKeys(val)
    );
  }
  return false;
};

export const tryParseDistanceJsonRoot = (val: unknown): unknown => {
  if (typeof val !== "string") {
    return val;
  }
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return val;
    }
  }
  return val;
};

const prepareDistanceRootObject = (
  val: unknown,
  isCodeMode: boolean,
): Record<string, unknown> | { passthrough: unknown } => {
  let rootVal: unknown = isCodeMode ? unwrapSingleWrappedRecordInput(val) : val;
  if (isCodeMode && isMapInstance(rootVal)) {
    const safeMap = mapToSafeDistanceRecord(rootVal);
    if (safeMap === undefined) {
      return { passthrough: INVALID_VECTOR_INPUT };
    }
    rootVal = safeMap;
  } else if (
    isCodeMode &&
    typeof rootVal === "string" &&
    rootVal.trim().startsWith("{") &&
    rootVal.trim().endsWith("}")
  ) {
    try {
      const parsed: unknown = JSON.parse(rootVal.trim());
      if (hasInvalidDistanceRawValue(parsed)) {
        return { passthrough: INVALID_VECTOR_INPUT };
      }
      rootVal = parsed;
    } catch {
      return { passthrough: val };
    }
  }
  if (!isPlainZeroArgObject(rootVal)) {
    return { passthrough: rootVal };
  }
  if (
    Object.getOwnPropertySymbols(rootVal).length > 0 ||
    Object.hasOwn(rootVal, "__proto__")
  ) {
    return { passthrough: INVALID_VECTOR_INPUT };
  }
  const rawObj: Record<string, unknown> = Object.fromEntries(
    Object.entries(rootVal),
  );
  if (hasBlankOrEmptyCanonicalDistanceOverride(rawObj)) {
    return { passthrough: INVALID_VECTOR_INPUT };
  }
  if (
    isCodeMode &&
    isMetricLikeValue(rawObj["vector1"]) &&
    (rawObj["metric"] === undefined || rawObj["metric"] === null)
  ) {
    const hasAltVectorKey = Object.entries(VECTOR_DISTANCE_ALIASES).some(
      ([aliasKey, targetKey]) =>
        (targetKey === "vector1" || targetKey === "vectors") &&
        rawObj[aliasKey] !== undefined &&
        rawObj[aliasKey] !== null,
    );
    if (hasAltVectorKey || rawObj["vectors"] !== undefined) {
      rawObj["metric"] = rawObj["vector1"];
      Reflect.deleteProperty(rawObj, "vector1");
    }
  }
  return rawObj;
};

/**
 * Normalize MCP & Code Mode `sqlite_vector_distance` inputs into canonical
 * `{ vector1, vector2, metric }` while preserving unknown/conflicting keys for `.strict()`.
 * Positional, container-unwrapping, and slot-swapping heuristics are gated behind `isCodeMode === true`.
 */
export const normalizeVectorDistanceInput = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  if (isCodeMode) {
    const directTuple = extractVectorPairTuple(val, true);
    if (directTuple !== undefined) {
      return normalizeVectorDistanceInput(
        { vector1: directTuple[0], vector2: directTuple[1] },
        true,
      );
    }
    const directSeq = unpackDistanceSequence(val);
    if (directSeq !== undefined) {
      return normalizeVectorDistanceInput(directSeq, true);
    }
  }
  const prepared = prepareDistanceRootObject(val, isCodeMode);
  if ("passthrough" in prepared && !isPlainZeroArgObject(val)) {
    return prepared.passthrough;
  }
  if ("passthrough" in prepared && Object.keys(prepared).length === 1) {
    return prepared.passthrough;
  }
  const movedRaw = resolveAliasesMoved(prepared, VECTOR_DISTANCE_ALIASES);
  if (!isPlainZeroArgObject(movedRaw)) {
    return INVALID_VECTOR_INPUT;
  }
  let obj: Record<string, unknown> = Object.fromEntries(
    Object.entries(movedRaw),
  );
  if (isCodeMode) {
    fillSingleFallbackVectorKey(obj);
    const preservedExtra = collectUnconsumedExtraKeys(obj);
    const nextInput = buildNextSequenceDistanceInput(obj, preservedExtra);
    if (nextInput !== undefined) {
      return normalizeVectorDistanceInput(nextInput, true);
    }
    obj = mergeDistanceMixedSlotOptions(obj, preservedExtra);
  }
  return finalizeDistanceTupleAndWrappedVectors(obj, isCodeMode);
};
