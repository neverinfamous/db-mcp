/**
 * Vector Distance Input Normalization Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNumberArray,
  isDecimalNumberString,
  isMapInstance,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import { normalizeVectorMetric } from "./helpers-id-meta.js";
import {
  hasInvalidVectorInputValue,
  VECTOR_BINARY_VALUE_KEYS,
} from "./helpers-strict.js";

export const VECTOR_DISTANCE_ALIASES: Record<string, string> = {
  v1: "vector1", v2: "vector2",
  vec1: "vector1", vec2: "vector2",
  vector_1: "vector1", vector_2: "vector2",
  vec_1: "vector1", vec_2: "vector2",
  vectorA: "vector1", vectorB: "vector2",
  vector_a: "vector1", vector_b: "vector2",
  vecA: "vector1", vecB: "vector2",
  vec_a: "vector1", vec_b: "vector2",
  a: "vector1", b: "vector2",
  x: "vector1", y: "vector2",
  first: "vector1", second: "vector2",
  firstVector: "vector1", secondVector: "vector2",
  first_vector: "vector1", second_vector: "vector2",
  left: "vector1", right: "vector2",
  leftVector: "vector1", rightVector: "vector2",
  left_vector: "vector1", right_vector: "vector2",
  source: "vector1", target: "vector2",
  sourceVector: "vector1", targetVector: "vector2",
  source_vector: "vector1", target_vector: "vector2",
  from: "vector1", to: "vector2",
  fromVector: "vector1", toVector: "vector2",
  from_vector: "vector1", to_vector: "vector2",
  embedding1: "vector1", embedding2: "vector2",
  embedding_1: "vector1", embedding_2: "vector2",
  embeddingA: "vector1", embeddingB: "vector2",
  embedding_a: "vector1", embedding_b: "vector2",
  emb1: "vector1", emb2: "vector2",
  emb_1: "vector1", emb_2: "vector2",
  embA: "vector1", embB: "vector2",
  emb_a: "vector1", emb_b: "vector2",
  queryVector: "vector1", query_vector: "vector1",
  pair: "vectors", items: "vectors", tuple: "vectors",
  distanceMetric: "metric", similarityMetric: "metric",
  distance_metric: "metric", similarity_metric: "metric",
  type: "metric", method: "metric", algorithm: "metric",
  algo: "metric", mode: "metric", measure: "metric",
};

const GENERIC_DISTANCE_VECTOR_ALIASES = new Set([
  "a", "b", "x", "y", "first", "second", "left", "right",
  "source", "target", "from", "to", "pair", "items", "tuple",
]);
const EXPLICIT_DISTANCE_METRIC_KEYS = [
  "metric", "distanceMetric", "similarityMetric", "distance_metric", "similarity_metric",
] as const;
const GENERIC_DISTANCE_METRIC_ALIASES = [
  "type", "method", "algorithm", "algo", "mode", "measure",
] as const;

export const isSetInstance = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isCoercibleNumericVector = (v: unknown): boolean => {
  if (!isVectorLikeValue(v)) return false;
  const coerced = coerceNumberArray(v);
  return (
    Array.isArray(coerced) &&
    coerced.length > 0 &&
    coerced.every((n) => typeof n === "number" && Number.isFinite(n))
  );
};

export const isPlainDistanceRecord = (
  v: unknown,
): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isVectorLikeValue(v) &&
  !isMapInstance(v);

export const isMetricLikeString = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  !v.trim().startsWith("[") &&
  !v.trim().startsWith("{") &&
  !v.includes(",") &&
  !isDecimalNumberString(v);

export const isMetricLikeValue = (v: unknown): boolean => {
  if (isMetricLikeString(v)) return true;
  if (Array.isArray(v) || isSetInstance(v)) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    return arr.length === 1 && isMetricLikeString(arr[0]);
  }
  return false;
};

export const extractWrappedVector = (v: unknown): unknown => {
  if (!isPlainDistanceRecord(v)) return undefined;
  const hasDistanceVectorAlias = Object.keys(v).some((k) => {
    if (k === "vector1" || k === "vector2" || k === "vectors") return true;
    if (
      !Object.hasOwn(VECTOR_DISTANCE_ALIASES, k) ||
      VECTOR_DISTANCE_ALIASES[k] === "metric"
    ) {
      return false;
    }
    if (!GENERIC_DISTANCE_VECTOR_ALIASES.has(k)) return true;
    return isCoercibleNumericVector(v[k]) || extractVectorPairTuple(v[k], true) !== undefined;
  });
  if (hasDistanceVectorAlias) return undefined;
  for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
    if (isCoercibleNumericVector(v[key])) return v[key];
  }
  for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
    if (isVectorLikeValue(v[key])) return v[key];
  }
  return undefined;
};

export const extractMetricFromWrappedVector = (v: unknown): unknown => {
  if (!isPlainDistanceRecord(v)) return undefined;
  for (const key of EXPLICIT_DISTANCE_METRIC_KEYS) {
    if (v[key] !== undefined && v[key] !== null) return v[key];
  }
  for (const key of GENERIC_DISTANCE_METRIC_ALIASES) {
    if (v[key] !== undefined && v[key] !== null) {
      const normalized = normalizeVectorMetric(v[key]);
      if (normalized === "cosine" || normalized === "euclidean" || normalized === "dot") {
        return v[key];
      }
    }
  }
  return undefined;
};

export const isVectorOrWrappedVector = (
  v: unknown,
  isCodeMode = false,
): boolean => {
  if (isMetricLikeValue(v)) return false;
  if (!isCodeMode && isSetInstance(v)) return false;
  if (isVectorLikeValue(v) || extractWrappedVector(v) !== undefined) return true;
  if (isCodeMode && (Array.isArray(v) || isSetInstance(v))) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    if (arr.length === 1 && extractWrappedVector(arr[0]) !== undefined) {
      return true;
    }
  }
  return false;
};

export const extractVectorPairTuple = (
  v: unknown,
  isCodeMode = false,
): [unknown, unknown] | undefined => {
  let candidate: unknown = v;
  if (isCodeMode && isSetInstance(v)) {
    candidate = Array.from(v);
  } else if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(v.trim());
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        hasInvalidVectorInputValue(parsed, {
          allowedBinaryKeys: VECTOR_BINARY_VALUE_KEYS,
          allowTupleBinary: true,
        })
      ) {
        return undefined;
      }
      candidate = parsed;
    } catch {
      return undefined;
    }
  }
  if (isCodeMode && Array.isArray(candidate) && candidate.length === 1) {
    return extractVectorPairTuple(candidate[0], isCodeMode);
  }
  if (
    Array.isArray(candidate) &&
    candidate.length === 2 &&
    isVectorOrWrappedVector(candidate[0], isCodeMode) &&
    isVectorOrWrappedVector(candidate[1], isCodeMode)
  ) {
    return [candidate[0], candidate[1]];
  }
  return undefined;
};

export const fillSingleFallbackVectorKey = (
  target: Record<string, unknown>,
): void => {
  const v1Present = target["vector1"] !== undefined && target["vector1"] !== null;
  const v2Present = target["vector2"] !== undefined && target["vector2"] !== null;
  const missingKey =
    v1Present && !v2Present
      ? "vector2"
      : v2Present && !v1Present
        ? "vector1"
        : undefined;
  if (missingKey === undefined) return;
  for (const key of ["vector", "vec", "embedding", "values", "normalized"]) {
    if (isVectorLikeValue(target[key])) {
      target[missingKey] = target[key];
      Reflect.deleteProperty(target, key);
      break;
    }
  }
};

export const mapToSafeDistanceRecord = (
  mapVal: Iterable<[unknown, unknown]>,
): Record<string, unknown> | undefined => {
  const entries: [string, unknown][] = [];
  for (const [k, val] of mapVal) {
    if (typeof k !== "string" || k === "__proto__") {
      return undefined;
    }
    entries.push([k, val]);
  }
  return Object.fromEntries(entries);
};

export const coerceDistanceOptionsRecord = (
  v: unknown,
): Record<string, unknown> | undefined => {
  let candidate: unknown = v;
  if (isMapInstance(v)) {
    candidate = mapToSafeDistanceRecord(v as Iterable<[unknown, unknown]>);
    if (candidate === undefined) {
      return undefined;
    }
  } else if (
    typeof v === "string" &&
    v.trim().startsWith("{") &&
    v.trim().endsWith("}")
  ) {
    try {
      const parsed: unknown = JSON.parse(v.trim());
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        hasInvalidVectorInputValue(parsed, {
          allowedBinaryKeys: VECTOR_BINARY_VALUE_KEYS,
          allowTupleBinary: true,
        })
      ) {
        return undefined;
      }
      candidate = parsed;
    } catch {
      return undefined;
    }
  }
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate) ||
    isSetInstance(candidate) ||
    isMetricLikeValue(candidate) ||
    isVectorOrWrappedVector(candidate, true) ||
    extractVectorPairTuple(candidate, true) !== undefined
  ) {
    return undefined;
  }
  const proto: unknown = Object.getPrototypeOf(candidate);
  if (
    (proto !== Object.prototype && proto !== null) ||
    Object.getOwnPropertySymbols(candidate).length > 0 ||
    Object.hasOwn(candidate, "__proto__")
  ) {
    return undefined;
  }
  const rawResolved = resolveAliasesMoved(candidate, VECTOR_DISTANCE_ALIASES);
  if (!isRecord(rawResolved)) {
    return undefined;
  }
  const resolved = rawResolved;
  for (const [alias, canonical] of Object.entries(VECTOR_DISTANCE_ALIASES)) {
    if (
      alias !== canonical &&
      alias in resolved &&
      resolved[alias] === undefined
    ) {
      Reflect.deleteProperty(resolved, alias);
    }
  }
  fillSingleFallbackVectorKey(resolved);
  // [INVARIANT] Require at least one distance option key so empty `{}` slots
  // (e.g. `{ vector1: {}, vector2: "[[1, 2], [3, 4]]" }` or `{ vector1: {}, vector2: [1, 2] }`)
  // are rejected on the failing field instead of being discarded and shifting `vector2`.
  if (
    resolved["vector1"] !== undefined ||
    resolved["vector2"] !== undefined ||
    resolved["vectors"] !== undefined ||
    resolved["metric"] !== undefined
  ) {
    return resolved;
  }
  return undefined;
};

export const mergeDistanceOptionsWithPositional = (
  optionsResolved: Record<string, unknown>,
  positionalArgs: unknown[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = Object.fromEntries(
    Object.entries(optionsResolved),
  );
  fillSingleFallbackVectorKey(merged);
  for (const rem of positionalArgs) {
    if (rem === undefined || rem === null) continue;
    if (isMetricLikeValue(rem) && (merged["metric"] === undefined || merged["metric"] === null)) {
      merged["metric"] = rem;
    } else if (
      extractVectorPairTuple(rem, true) !== undefined &&
      (merged["vector1"] === undefined || merged["vector1"] === null) &&
      (merged["vector2"] === undefined || merged["vector2"] === null) &&
      (merged["vectors"] === undefined || merged["vectors"] === null)
    ) {
      merged["vectors"] = rem;
    } else if (merged["vector1"] === undefined || merged["vector1"] === null) {
      merged["vector1"] = rem;
    } else if (merged["vector2"] === undefined || merged["vector2"] === null) {
      merged["vector2"] = rem;
    } else if (merged["metric"] === undefined || merged["metric"] === null) {
      merged["metric"] = rem;
    } else {
      merged["extraPositional"] = rem;
    }
  }
  return merged;
};

export const unpackDistanceSequence = (
  v: unknown,
): Record<string, unknown> | undefined => {
  let candidate: unknown = v;
  if (isSetInstance(v)) {
    candidate = Array.from(v);
  } else if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(v.trim());
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        hasInvalidVectorInputValue(parsed, {
          allowedBinaryKeys: VECTOR_BINARY_VALUE_KEYS,
          allowTupleBinary: true,
        })
      ) {
        return undefined;
      }
      candidate = parsed;
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(candidate) || extractVectorPairTuple(candidate, true) !== undefined) {
    return undefined;
  }
  const items: unknown[] = candidate.filter((x) => x !== undefined && x !== null);
  if (items.length === 1) {
    const single: unknown = items[0];
    const singleOpts = coerceDistanceOptionsRecord(single);
    if (singleOpts !== undefined) return singleOpts;
    const singlePair = extractVectorPairTuple(single, true);
    if (singlePair !== undefined) {
      return { vector1: singlePair[0], vector2: singlePair[1] };
    }
    return unpackDistanceSequence(single);
  }
  if (items.length >= 2) {
    const isDistanceSlotItem = (el: unknown): boolean =>
      isVectorOrWrappedVector(el, true) ||
      isMetricLikeValue(el) ||
      extractVectorPairTuple(el, true) !== undefined ||
      coerceDistanceOptionsRecord(el) !== undefined;
    const hasVectorOrOptions = items.some(
      (el) =>
        isVectorOrWrappedVector(el, true) ||
        extractVectorPairTuple(el, true) !== undefined ||
        coerceDistanceOptionsRecord(el) !== undefined,
    );
    if (hasVectorOrOptions && items.every(isDistanceSlotItem)) {
      return {
        vector1: items[0],
        vector2: items[1],
        ...(items.length >= 3 ? { metric: items[2] } : {}),
        ...(items.length >= 4 ? { extraOptions: items.slice(3) } : {}),
      };
    }
  }
  return undefined;
};
