/**
 * Vector Distance & Normalize Input Schemas and Helpers
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import {
  coerceNumberArray,
  isMapInstance,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import { normalizeVectorMetric } from "./helpers-id-meta.js";
import {
  VECTOR_DISTANCE_ALIASES,
  coerceDistanceOptionsRecord,
  extractMetricFromWrappedVector,
  extractVectorPairTuple,
  extractWrappedVector,
  fillSingleFallbackVectorKey,
  isMetricLikeValue,
  isSetInstance,
  isVectorOrWrappedVector,
  mergeDistanceOptionsWithPositional,
  unpackDistanceSequence,
} from "./distance-helpers.js";

const unwrapSingleWrappedRecordInput = (v: unknown): unknown => {
  if (Array.isArray(v) || isSetInstance(v)) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    if (arr.length === 1 && !isVectorLikeValue(arr[0])) {
      return unwrapSingleWrappedRecordInput(arr[0]);
    }
  }
  return v;
};

const normalizeVectorDistanceInput = (val: unknown): unknown => {
  const directTuple = extractVectorPairTuple(val);
  if (directTuple !== undefined) {
    return normalizeVectorDistanceInput({
      vector1: directTuple[0],
      vector2: directTuple[1],
    });
  }
  const directSeq = unpackDistanceSequence(val);
  if (directSeq !== undefined) {
    return normalizeVectorDistanceInput(directSeq);
  }
  let rootVal: unknown = unwrapSingleWrappedRecordInput(val);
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
  if (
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
      delete rawObj["vector1"];
    }
  }
  let obj = resolveAliases(rawObj, VECTOR_DISTANCE_ALIASES) as Record<
    string,
    unknown
  >;
  fillSingleFallbackVectorKey(obj);

  // Unpack single-slot or vectors-slot sequence (e.g. Code Mode single-arg [[v1, v2, metric]] or [{vector1, vector2}])
  const v1Seq =
    obj["vector2"] === undefined ||
    obj["vector2"] === null ||
    isMetricLikeValue(obj["vector2"])
      ? unpackDistanceSequence(obj["vector1"])
      : undefined;
  const vectorsSeq =
    v1Seq === undefined &&
    (obj["vector1"] === undefined ||
      obj["vector1"] === null ||
      isMetricLikeValue(obj["vector1"])) &&
    (obj["vector2"] === undefined ||
      obj["vector2"] === null ||
      isMetricLikeValue(obj["vector2"]))
      ? unpackDistanceSequence(obj["vectors"])
      : undefined;
  const unpackedSeq = v1Seq ?? vectorsSeq;
  if (unpackedSeq !== undefined) {
    const extraMetric =
      obj["metric"] ??
      (v1Seq !== undefined && isMetricLikeValue(obj["vector2"])
        ? obj["vector2"]
        : undefined) ??
      (vectorsSeq !== undefined && isMetricLikeValue(obj["vector1"])
        ? obj["vector1"]
        : undefined) ??
      (vectorsSeq !== undefined && isMetricLikeValue(obj["vector2"])
        ? obj["vector2"]
        : undefined);
    const nextInput =
      extraMetric !== undefined && unpackedSeq["metric"] === undefined
        ? { ...unpackedSeq, metric: extraMetric }
        : extraMetric !== undefined
          ? {
              ...unpackedSeq,
              extraOptions: [
                ...(Array.isArray(unpackedSeq["extraOptions"])
                  ? (unpackedSeq["extraOptions"] as unknown[])
                  : []),
                extraMetric,
              ],
            }
          : unpackedSeq;
    return normalizeVectorDistanceInput(nextInput);
  }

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
    obj["vector2"] === undefined ||
    obj["vector2"] === null ||
    isMetricLikeValue(obj["vector2"])
      ? extractVectorPairTuple(obj["vector1"])
      : undefined;
  const v2Tuple =
    v1Tuple === undefined &&
    (obj["vector1"] === undefined ||
      obj["vector1"] === null ||
      (isMetricLikeValue(obj["vector1"]) &&
        (obj["metric"] === undefined || obj["metric"] === null)))
      ? (extractVectorPairTuple(obj["vector2"]) ??
        extractVectorPairTuple(obj["vectors"]))
      : undefined;
  const vectorsTuple =
    v1Tuple === undefined &&
    v2Tuple === undefined &&
    (obj["vector1"] === undefined || obj["vector1"] === null) &&
    (obj["vector2"] === undefined || obj["vector2"] === null)
      ? extractVectorPairTuple(obj["vectors"])
      : undefined;
  const tupleCandidate = v1Tuple ?? v2Tuple ?? vectorsTuple;

  if (tupleCandidate !== undefined) {
    if (
      isMetricLikeValue(obj["vector2"]) &&
      (obj["metric"] === undefined || obj["metric"] === null)
    ) {
      obj["metric"] = obj["vector2"];
    } else if (
      v2Tuple !== undefined &&
      isMetricLikeValue(obj["vector1"]) &&
      (obj["metric"] === undefined || obj["metric"] === null)
    ) {
      obj["metric"] = obj["vector1"];
    }
    obj["vector1"] = tupleCandidate[0];
    obj["vector2"] = tupleCandidate[1];
    delete obj["vectors"];
  }

  if (
    isMetricLikeValue(obj["vector1"]) &&
    isVectorOrWrappedVector(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector1"];
    obj["vector1"] = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  } else if (
    isVectorOrWrappedVector(obj["vector1"]) &&
    isMetricLikeValue(obj["vector2"]) &&
    isVectorOrWrappedVector(obj["metric"])
  ) {
    const metricVal = obj["vector2"];
    obj["vector2"] = obj["metric"];
    obj["metric"] = metricVal;
  }

  const rawV1 = unwrapSingleWrappedRecordInput(obj["vector1"]);
  const wrapped1 = extractWrappedVector(rawV1);
  if (wrapped1 !== undefined) {
    if (obj["metric"] === undefined || obj["metric"] === null) {
      const wMetric1 = extractMetricFromWrappedVector(rawV1);
      if (wMetric1 !== undefined) obj["metric"] = wMetric1;
    }
    obj["vector1"] = wrapped1;
  }
  const rawV2 = unwrapSingleWrappedRecordInput(obj["vector2"]);
  const wrapped2 = extractWrappedVector(rawV2);
  if (wrapped2 !== undefined) {
    if (obj["metric"] === undefined || obj["metric"] === null) {
      const wMetric2 = extractMetricFromWrappedVector(rawV2);
      if (wMetric2 !== undefined) obj["metric"] = wMetric2;
    }
    obj["vector2"] = wrapped2;
  }

  return obj;
};

const normalizeVectorNormalizeInput = (val: unknown): unknown => {
  let rootVal: unknown = unwrapSingleWrappedRecordInput(val);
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
    const unwrappedVecField = unwrapSingleWrappedRecordInput(rawRec["vector"]);
    if (isMapInstance(unwrappedVecField)) {
      const innerMap = Object.fromEntries(
        unwrappedVecField as Iterable<readonly [string, unknown]>,
      );
      delete rawRec["vector"];
      Object.assign(rawRec, innerMap);
    } else if (
      typeof unwrappedVecField === "object" &&
      unwrappedVecField !== null &&
      !Array.isArray(unwrappedVecField) &&
      !isVectorLikeValue(unwrappedVecField)
    ) {
      delete rawRec["vector"];
      Object.assign(rawRec, unwrappedVecField as Record<string, unknown>);
    } else if (
      typeof unwrappedVecField === "string" &&
      unwrappedVecField.trim().startsWith("{") &&
      unwrappedVecField.trim().endsWith("}")
    ) {
      try {
        const parsedInner: unknown = JSON.parse(unwrappedVecField.trim());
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
