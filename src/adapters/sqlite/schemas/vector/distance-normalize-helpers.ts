import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { hasBlankOrEmptyCanonicalOverride } from "./direct-strict-guards.js";
import {
  VECTOR_DISTANCE_ALIASES,
  coerceDistanceOptionsRecord,
  extractMetricFromWrappedVector,
  extractVectorPairTuple,
  extractWrappedVector,
  isMetricLikeValue,
  isVectorOrWrappedVector,
  mergeDistanceOptionsWithPositional,
  unpackDistanceSequence,
} from "./distance-helpers.js";
import { isVectorLikeValue } from "./helpers-coercion.js";
import { isVectorSetInstance } from "./helpers-strict.js";

const DISTANCE_CONSUMED_SLOT_KEYS: ReadonlySet<string> = new Set([
  "vector1",
  "vector2",
  "vectors",
  "metric",
  "extraOptions",
]);

const DISTANCE_CANONICAL_KEYS = [
  "vector1",
  "vector2",
  "vectors",
  "metric",
] as const;

export const hasBlankOrEmptyCanonicalDistanceOverride = (
  val: unknown,
): boolean => {
  if (
    hasBlankOrEmptyCanonicalOverride(
      val,
      VECTOR_DISTANCE_ALIASES,
      DISTANCE_CANONICAL_KEYS,
    )
  ) {
    return true;
  }
  if (!isPlainZeroArgObject(val)) return false;
  for (const canonical of DISTANCE_CANONICAL_KEYS) {
    if (!(canonical in val)) continue;
    const cVal = val[canonical];
    const aliasVals = Object.entries(VECTOR_DISTANCE_ALIASES)
      .filter(([alias, target]) => target === canonical && alias in val)
      .map(([alias]) => val[alias]);
    if (cVal === null && aliasVals.some((v) => v !== undefined && v !== null)) {
      return true;
    }
    if (
      cVal !== undefined &&
      cVal !== null &&
      aliasVals.some((v) => v === null)
    ) {
      return true;
    }
  }
  return false;
};

export const unwrapSingleWrappedRecordInput = (v: unknown): unknown => {
  if (Array.isArray(v) || isVectorSetInstance(v)) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    if (arr.length === 1 && !isVectorLikeValue(arr[0])) {
      return unwrapSingleWrappedRecordInput(arr[0]);
    }
  }
  return v;
};

export const collectUnconsumedExtraKeys = (
  record: Record<string, unknown>,
): Record<string, unknown> => {
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (!DISTANCE_CONSUMED_SLOT_KEYS.has(k)) {
      extra[k] = v;
    }
  }
  return extra;
};

export const buildNextSequenceDistanceInput = (
  obj: Record<string, unknown>,
  preservedExtra: Record<string, unknown>,
): Record<string, unknown> | undefined => {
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
  if (unpackedSeq === undefined) return undefined;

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

  if (extraMetric === undefined) {
    return { ...unpackedSeq, ...preservedExtra };
  }
  if (unpackedSeq["metric"] === undefined) {
    return { ...unpackedSeq, metric: extraMetric, ...preservedExtra };
  }
  const existingExtras: readonly unknown[] = Array.isArray(
    unpackedSeq["extraOptions"],
  )
    ? unpackedSeq["extraOptions"]
    : [];
  return {
    ...unpackedSeq,
    ...preservedExtra,
    extraOptions: [...existingExtras, extraMetric],
  };
};

export const mergeDistanceMixedSlotOptions = (
  obj: Record<string, unknown>,
  preservedExtra: Record<string, unknown>,
): Record<string, unknown> => {
  const v1Opts = coerceDistanceOptionsRecord(obj["vector1"]);
  const v2Opts = coerceDistanceOptionsRecord(obj["vector2"]);
  const mOpts = coerceDistanceOptionsRecord(obj["metric"]);
  const extraSlotList: readonly unknown[] = Array.isArray(obj["extraOptions"])
    ? obj["extraOptions"]
    : [];
  Reflect.deleteProperty(obj, "extraOptions");
  if (
    v1Opts === undefined &&
    v2Opts === undefined &&
    mOpts === undefined &&
    extraSlotList.length === 0
  ) {
    return obj;
  }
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
  const nextObj = mergeDistanceOptionsWithPositional(mergedOpts, positionalRem);
  for (const [k, v] of Object.entries(preservedExtra)) {
    if (!(k in nextObj)) {
      nextObj[k] = v;
    }
  }
  return nextObj;
};

const applyTupleCandidateToDistanceObj = (
  obj: Record<string, unknown>,
  isCodeMode: boolean,
): void => {
  const v1Tuple =
    isCodeMode &&
    (obj["vector2"] === undefined ||
      obj["vector2"] === null ||
      isMetricLikeValue(obj["vector2"]))
      ? extractVectorPairTuple(obj["vector1"], true)
      : undefined;
  const v2Tuple =
    isCodeMode &&
    v1Tuple === undefined &&
    (obj["vector1"] === undefined ||
      obj["vector1"] === null ||
      (isMetricLikeValue(obj["vector1"]) &&
        (obj["metric"] === undefined || obj["metric"] === null)))
      ? (extractVectorPairTuple(obj["vector2"], true) ??
        extractVectorPairTuple(obj["vectors"], true))
      : undefined;
  const vectorsTuple =
    v1Tuple === undefined &&
    v2Tuple === undefined &&
    (isCodeMode
      ? (obj["vector1"] === undefined || obj["vector1"] === null) &&
        (obj["vector2"] === undefined || obj["vector2"] === null)
      : obj["vector1"] === undefined && obj["vector2"] === undefined)
      ? extractVectorPairTuple(obj["vectors"], isCodeMode)
      : undefined;
  const tupleCandidate = v1Tuple ?? v2Tuple ?? vectorsTuple;
  if (tupleCandidate === undefined) return;

  if (isCodeMode) {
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
  }
  obj["vector1"] = tupleCandidate[0];
  obj["vector2"] = tupleCandidate[1];
  Reflect.deleteProperty(obj, "vectors");
};

const unwrapVectorSlotIfWrapped = (
  obj: Record<string, unknown>,
  slotKey: "vector1" | "vector2",
  isCodeMode: boolean,
): void => {
  const rawVal = isCodeMode
    ? unwrapSingleWrappedRecordInput(obj[slotKey])
    : obj[slotKey];
  const wrapped = extractWrappedVector(rawVal);
  if (wrapped === undefined) return;
  if (isCodeMode && (obj["metric"] === undefined || obj["metric"] === null)) {
    const wMetric = extractMetricFromWrappedVector(rawVal);
    if (wMetric !== undefined) obj["metric"] = wMetric;
  }
  obj[slotKey] = wrapped;
};

export const finalizeDistanceTupleAndWrappedVectors = (
  obj: Record<string, unknown>,
  isCodeMode: boolean,
): Record<string, unknown> => {
  applyTupleCandidateToDistanceObj(obj, isCodeMode);

  if (isCodeMode) {
    if (
      isMetricLikeValue(obj["vector1"]) &&
      isVectorOrWrappedVector(obj["vector2"], true) &&
      isVectorOrWrappedVector(obj["metric"], true)
    ) {
      const metricVal = obj["vector1"];
      obj["vector1"] = obj["vector2"];
      obj["vector2"] = obj["metric"];
      obj["metric"] = metricVal;
    } else if (
      isVectorOrWrappedVector(obj["vector1"], true) &&
      isMetricLikeValue(obj["vector2"]) &&
      isVectorOrWrappedVector(obj["metric"], true)
    ) {
      const metricVal = obj["vector2"];
      obj["vector2"] = obj["metric"];
      obj["metric"] = metricVal;
    }
  }

  unwrapVectorSlotIfWrapped(obj, "vector1", isCodeMode);
  unwrapVectorSlotIfWrapped(obj, "vector2", isCodeMode);
  return obj;
};
