/**
 * Vector Distance & Normalize Input Schemas and Helpers
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import {
  coerceNumberArray,
  isDecimalNumberString,
  isMapInstance,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import { normalizeVectorMetric } from "./helpers-id-meta.js";

const VECTOR_DISTANCE_ALIASES: Record<string, string> = {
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

const isCoercibleNumericVector = (v: unknown): boolean => {
  if (!isVectorLikeValue(v)) return false;
  const coerced = coerceNumberArray(v);
  return (
    Array.isArray(coerced) &&
    coerced.length > 0 &&
    coerced.every((n) => typeof n === "number" && Number.isFinite(n))
  );
};

const isPlainDistanceRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isVectorLikeValue(v) &&
  !isMapInstance(v);

const extractWrappedVector = (v: unknown): unknown => {
  if (!isPlainDistanceRecord(v)) return undefined;
  const hasDistanceVectorAlias = Object.keys(v).some((k) => {
    if (k === "vector1" || k === "vector2" || k === "vectors") return true;
    if (!(k in VECTOR_DISTANCE_ALIASES) || VECTOR_DISTANCE_ALIASES[k] === "metric") {
      return false;
    }
    if (!GENERIC_DISTANCE_VECTOR_ALIASES.has(k)) return true;
    return isCoercibleNumericVector(v[k]) || extractVectorPairTuple(v[k]) !== undefined;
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

const extractMetricFromWrappedVector = (v: unknown): unknown => {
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

const isVectorOrWrappedVector = (v: unknown): boolean =>
  isVectorLikeValue(v) || extractWrappedVector(v) !== undefined;

const isMetricLikeString = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  !v.trim().startsWith("[") &&
  !v.trim().startsWith("{") &&
  !v.includes(",") &&
  !isDecimalNumberString(v);

const extractVectorPairTuple = (v: unknown): [unknown, unknown] | undefined => {
  let candidate: unknown = v;
  if (v instanceof Set || Object.prototype.toString.call(v) === "[object Set]") {
    candidate = Array.from(v as Iterable<unknown>);
  } else if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      candidate = JSON.parse(v.trim());
    } catch {
      return undefined;
    }
  }
  if (
    Array.isArray(candidate) &&
    candidate.length === 2 &&
    isVectorOrWrappedVector(candidate[0]) &&
    isVectorOrWrappedVector(candidate[1])
  ) {
    return [
      extractWrappedVector(candidate[0]) ?? candidate[0],
      extractWrappedVector(candidate[1]) ?? candidate[1],
    ];
  }
  return undefined;
};

const fillSingleFallbackVectorKey = (target: Record<string, unknown>): void => {
  const missingKey =
    target["vector1"] !== undefined && target["vector2"] === undefined
      ? "vector2"
      : target["vector2"] !== undefined && target["vector1"] === undefined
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

const coerceDistanceOptionsRecord = (
  v: unknown,
): Record<string, unknown> | undefined => {
  let candidate: unknown = v;
  if (isMapInstance(v)) {
    candidate = Object.fromEntries(v as Iterable<[unknown, unknown]>);
  } else if (
    typeof v === "string" &&
    v.trim().startsWith("{") &&
    v.trim().endsWith("}")
  ) {
    try {
      candidate = JSON.parse(v.trim());
    } catch {
      return undefined;
    }
  }
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate) ||
    isVectorOrWrappedVector(candidate) ||
    extractVectorPairTuple(candidate) !== undefined
  ) {
    return undefined;
  }
  const resolved = resolveAliases(
    candidate,
    VECTOR_DISTANCE_ALIASES,
  ) as Record<string, unknown>;
  fillSingleFallbackVectorKey(resolved);
  if (
    resolved["vector1"] !== undefined ||
    resolved["vector2"] !== undefined ||
    resolved["vectors"] !== undefined ||
    resolved["metric"] !== undefined ||
    Object.keys(candidate).length === 0
  ) {
    return resolved;
  }
  return undefined;
};

const mergeDistanceOptionsWithPositional = (
  optionsResolved: Record<string, unknown>,
  positionalArgs: unknown[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...optionsResolved };
  fillSingleFallbackVectorKey(merged);
  for (const rem of positionalArgs) {
    if (rem === undefined || rem === null) continue;
    if (isMetricLikeString(rem) && merged["metric"] === undefined) {
      merged["metric"] = rem;
    } else if (
      extractVectorPairTuple(rem) !== undefined &&
      merged["vector1"] === undefined &&
      merged["vector2"] === undefined &&
      merged["vectors"] === undefined
    ) {
      merged["vectors"] = rem;
    } else if (merged["vector1"] === undefined) {
      merged["vector1"] = rem;
    } else if (merged["vector2"] === undefined) {
      merged["vector2"] = rem;
    } else if (merged["metric"] === undefined) {
      merged["metric"] = rem;
    }
  }
  return merged;
};

const normalizeVectorDistanceInput = (val: unknown): unknown => {
  const directTuple = extractVectorPairTuple(val);
  if (directTuple !== undefined) {
    return { vector1: directTuple[0], vector2: directTuple[1] };
  }
  let rootVal: unknown = val;
  if (isMapInstance(rootVal)) {
    rootVal = Object.fromEntries(rootVal as Iterable<[unknown, unknown]>);
  } else if (
    typeof rootVal === "string" &&
    rootVal.trim().startsWith("{") &&
    rootVal.trim().endsWith("}")
  ) {
    try {
      rootVal = JSON.parse(rootVal.trim());
    } catch {
      return val;
    }
  }
  if (typeof rootVal !== "object" || rootVal === null || Array.isArray(rootVal)) {
    return rootVal;
  }
  const rawObj = { ...(rootVal as Record<string, unknown>) };
  if (isMetricLikeString(rawObj["vector1"]) && rawObj["metric"] === undefined) {
    const hasAltVectorKey = Object.entries(VECTOR_DISTANCE_ALIASES).some(
      ([aliasKey, targetKey]) =>
        (targetKey === "vector1" || targetKey === "vectors") &&
        rawObj[aliasKey] !== undefined &&
        rawObj[aliasKey] !== null,
    );
    if (hasAltVectorKey || rawObj["vectors"] !== undefined) {
      rawObj["metric"] = rawObj["vector1"];
      delete rawObj["vector1"];
    }
  }
  let obj = resolveAliases(rawObj, VECTOR_DISTANCE_ALIASES) as Record<
    string,
    unknown
  >;
  fillSingleFallbackVectorKey(obj);

  // Handle Code Mode options object(s) mixed with positional args in any slot
  const v1Opts = coerceDistanceOptionsRecord(obj["vector1"]);
  const v2Opts = coerceDistanceOptionsRecord(obj["vector2"]);
  const mOpts = coerceDistanceOptionsRecord(obj["metric"]);
  const extraSlotList = Array.isArray(obj["extraOptions"])
    ? (obj["extraOptions"] as unknown[])
    : [];
  delete obj["extraOptions"];
  if (
    v1Opts !== undefined ||
    v2Opts !== undefined ||
    mOpts !== undefined ||
    extraSlotList.length > 0
  ) {
    const mergedOpts: Record<string, unknown> = {};
    const positionalRem: unknown[] = [];
    const allSlots: [unknown, Record<string, unknown> | undefined][] = [
      [obj["vector1"], v1Opts],
      [obj["vector2"], v2Opts],
      [obj["metric"], mOpts],
      ...extraSlotList.map(
        (s): [unknown, Record<string, unknown> | undefined] => [
          s,
          coerceDistanceOptionsRecord(s),
        ],
      ),
    ];
    for (const [rawSlot, optsRec] of allSlots) {
      if (optsRec !== undefined) {
        for (const [k, v] of Object.entries(optsRec)) {
          if (
            v !== undefined &&
            (mergedOpts[k] === undefined || mergedOpts[k] === null)
          ) {
            mergedOpts[k] = v;
          }
        }
      } else if (rawSlot !== undefined && rawSlot !== null) {
        positionalRem.push(rawSlot);
      }
    }
    obj = mergeDistanceOptionsWithPositional(mergedOpts, positionalRem);
  }

  const v1Tuple =
    obj["vector2"] === undefined || isMetricLikeString(obj["vector2"])
      ? extractVectorPairTuple(obj["vector1"])
      : undefined;
  const v2Tuple =
    v1Tuple === undefined &&
    isMetricLikeString(obj["vector1"]) &&
    obj["metric"] === undefined
      ? (extractVectorPairTuple(obj["vector2"]) ??
        extractVectorPairTuple(obj["vectors"]))
      : undefined;
  const vectorsTuple =
    v1Tuple === undefined &&
    v2Tuple === undefined &&
    obj["vector1"] === undefined &&
    obj["vector2"] === undefined
      ? extractVectorPairTuple(obj["vectors"])
      : undefined;
  const tupleCandidate = v1Tuple ?? v2Tuple ?? vectorsTuple;

  if (tupleCandidate !== undefined) {
    if (isMetricLikeString(obj["vector2"]) && obj["metric"] === undefined) {
      obj["metric"] = obj["vector2"];
    } else if (
      v2Tuple !== undefined &&
      isMetricLikeString(obj["vector1"]) &&
      obj["metric"] === undefined
    ) {
      obj["metric"] = obj["vector1"];
    }
    obj["vector1"] = tupleCandidate[0];
    obj["vector2"] = tupleCandidate[1];
    delete obj["vectors"];
  }

  if (
    isMetricLikeString(obj["vector1"]) &&
    isVectorOrWrappedVector(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector1"];
    obj["vector1"] = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  } else if (
    isVectorOrWrappedVector(obj["vector1"]) &&
    isMetricLikeString(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  }

  const wrapped1 = extractWrappedVector(obj["vector1"]);
  if (wrapped1 !== undefined) {
    if (obj["metric"] === undefined) {
      const wMetric1 = extractMetricFromWrappedVector(obj["vector1"]);
      if (wMetric1 !== undefined) obj["metric"] = wMetric1;
    }
    obj["vector1"] = wrapped1;
  }
  const wrapped2 = extractWrappedVector(obj["vector2"]);
  if (wrapped2 !== undefined) {
    if (obj["metric"] === undefined) {
      const wMetric2 = extractMetricFromWrappedVector(obj["vector2"]);
      if (wMetric2 !== undefined) obj["metric"] = wMetric2;
    }
    obj["vector2"] = wrapped2;
  }

  return obj;
};

const normalizeVectorNormalizeInput = (val: unknown): unknown => {
  let rootVal: unknown = val;
  if (isMapInstance(rootVal)) {
    rootVal = Object.fromEntries(
      rootVal as Iterable<readonly [string, unknown]>,
    );
  } else if (
    typeof rootVal === "string" &&
    rootVal.trim().startsWith("{") &&
    rootVal.trim().endsWith("}")
  ) {
    try {
      const parsed: unknown = JSON.parse(rootVal.trim());
      rootVal = parsed;
    } catch {
      return val;
    }
  }
  if (
    typeof rootVal === "object" &&
    rootVal !== null &&
    !Array.isArray(rootVal)
  ) {
    const rawRec = { ...(rootVal as Record<string, unknown>) };
    if (isMapInstance(rawRec["vector"])) {
      const innerMap = Object.fromEntries(
        rawRec["vector"] as Iterable<readonly [string, unknown]>,
      );
      delete rawRec["vector"];
      Object.assign(rawRec, innerMap);
    } else if (
      typeof rawRec["vector"] === "string" &&
      rawRec["vector"].trim().startsWith("{") &&
      rawRec["vector"].trim().endsWith("}")
    ) {
      try {
        const parsedInner: unknown = JSON.parse(rawRec["vector"].trim());
        if (
          typeof parsedInner === "object" &&
          parsedInner !== null &&
          !Array.isArray(parsedInner)
        ) {
          delete rawRec["vector"];
          Object.assign(rawRec, parsedInner);
        }
      } catch {
        // Keep raw string so Zod reports expected array
      }
    }
    rootVal = rawRec;
  }
  return resolveAliases(rootVal, {
    vec: "vector",
    v: "vector",
    embedding: "vector",
    values: "vector",
    data: "vector",
    input: "vector",
    normalized: "vector",
    original: "vector",
  });
};

export const VectorNormalizeSchema = z.preprocess(
  normalizeVectorNormalizeInput,
  z.object({
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector to normalize"),
    ),
  }),
);

export const VectorDistanceSchema = z.preprocess(
  normalizeVectorDistanceInput,
  z.object({
    vector1: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("First vector"),
    ),
    vector2: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Second vector"),
    ),
    metric: z.preprocess(
      normalizeVectorMetric,
      z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
    ).describe("Distance metric"),
  }),
);

export type VectorNormalizeInput = z.infer<typeof VectorNormalizeSchema>;
export type VectorDistanceInput = z.infer<typeof VectorDistanceSchema>;
