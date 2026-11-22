/**
 * Vector Distance Strict Normalization Helpers (Part 6)
 * Extracted from distance-schema.ts to keep every vector schema module under 500 lines.
 */

import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import { isMapInstance, isVectorLikeValue } from "./helpers-coercion.js";
import {
  INVALID_VECTOR_INPUT,
  hasInvalidVectorInputValue,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import { hasBlankOrEmptyCanonicalOverride } from "./direct-strict-guards.js";
import {
  VECTOR_DISTANCE_ALIASES,
  coerceDistanceOptionsRecord,
  extractMetricFromWrappedVector,
  extractVectorPairTuple,
  extractWrappedVector,
  fillSingleFallbackVectorKey,
  isMetricLikeValue,
  isVectorOrWrappedVector,
  mapToSafeDistanceRecord,
  mergeDistanceOptionsWithPositional,
  unpackDistanceSequence,
} from "./distance-helpers.js";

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

const DISTANCE_CONSUMED_SLOT_KEYS: ReadonlySet<string> = new Set([
  "vector1",
  "vector2",
  "vectors",
  "metric",
  "extraOptions",
]);

const UNSAFE_DISTANCE_MAP_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const DISTANCE_CANONICAL_KEYS = ["vector1", "vector2", "vectors", "metric"] as const;

const hasBlankOrEmptyCanonicalDistanceOverride = (val: unknown): boolean => {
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
    if (cVal !== undefined && cVal !== null && aliasVals.some((v) => v === null)) {
      return true;
    }
  }
  return false;
};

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
    for (const [k, v] of val as Iterable<[unknown, unknown]>) {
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

const unwrapSingleWrappedRecordInput = (v: unknown): unknown => {
  if (Array.isArray(v) || isVectorSetInstance(v)) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    if (arr.length === 1 && !isVectorLikeValue(arr[0])) {
      return unwrapSingleWrappedRecordInput(arr[0]);
    }
  }
  return v;
};

const collectUnconsumedExtraKeys = (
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

/**
 * Normalize MCP & Code Mode `sqlite_vector_distance` inputs into canonical
 * `{ vector1, vector2, metric }` while preserving unknown/conflicting keys for `.strict()`.
 * Positional, container-unwrapping, and slot-swapping heuristics are gated behind `isCodeMode === true`.
 */
export const normalizeVectorDistanceInput = (
  val: unknown,
  isCodeMode = true,
): unknown => {
  if (isCodeMode) {
    const directTuple = extractVectorPairTuple(val, true);
    if (directTuple !== undefined) {
      return normalizeVectorDistanceInput(
        {
          vector1: directTuple[0],
          vector2: directTuple[1],
        },
        true,
      );
    }
    const directSeq = unpackDistanceSequence(val);
    if (directSeq !== undefined) {
      return normalizeVectorDistanceInput(directSeq, true);
    }
  }

  let rootVal: unknown = isCodeMode ? unwrapSingleWrappedRecordInput(val) : val;
  if (isCodeMode && isMapInstance(rootVal)) {
    const safeMap = mapToSafeDistanceRecord(
      rootVal as Iterable<[unknown, unknown]>,
    );
    if (safeMap === undefined) {
      return INVALID_VECTOR_INPUT;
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
        return INVALID_VECTOR_INPUT;
      }
      rootVal = parsed;
    } catch {
      return val;
    }
  }

  if (!isPlainZeroArgObject(rootVal)) {
    return rootVal;
  }
  if (
    Object.getOwnPropertySymbols(rootVal).length > 0 ||
    Object.prototype.hasOwnProperty.call(rootVal, "__proto__")
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const rawObj: Record<string, unknown> = Object.fromEntries(
    Object.entries(rootVal),
  );
  if (hasBlankOrEmptyCanonicalDistanceOverride(rawObj)) {
    return INVALID_VECTOR_INPUT;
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

  const movedRaw = resolveAliasesMoved(rawObj, VECTOR_DISTANCE_ALIASES);
  if (!isPlainZeroArgObject(movedRaw)) {
    return INVALID_VECTOR_INPUT;
  }
  let obj: Record<string, unknown> = Object.fromEntries(
    Object.entries(movedRaw),
  );
  if (isCodeMode) {
    fillSingleFallbackVectorKey(obj);
  }

  const preservedExtra = collectUnconsumedExtraKeys(obj);

  // Unpack single-slot or vectors-slot sequence (e.g. Code Mode single-arg [[v1, v2, metric]])
  if (isCodeMode) {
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
      const nextInput: Record<string, unknown> =
        extraMetric !== undefined && unpackedSeq["metric"] === undefined
          ? { ...unpackedSeq, metric: extraMetric, ...preservedExtra }
          : extraMetric !== undefined
            ? {
                ...unpackedSeq,
                ...preservedExtra,
                extraOptions: [
                  ...(Array.isArray(unpackedSeq["extraOptions"])
                    ? (unpackedSeq["extraOptions"] as unknown[])
                    : []),
                  extraMetric,
                ],
              }
            : { ...unpackedSeq, ...preservedExtra };
      return normalizeVectorDistanceInput(nextInput, true);
    }

    // Handle Code Mode options object(s) mixed with positional args in any slot
    const v1Opts = coerceDistanceOptionsRecord(obj["vector1"]);
    const v2Opts = coerceDistanceOptionsRecord(obj["vector2"]);
    const mOpts = coerceDistanceOptionsRecord(obj["metric"]);
    const extraSlotList = Array.isArray(obj["extraOptions"])
      ? (obj["extraOptions"] as unknown[])
      : [];
    Reflect.deleteProperty(obj, "extraOptions");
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
      for (const [k, v] of Object.entries(preservedExtra)) {
        if (!(k in obj)) {
          obj[k] = v;
        }
      }
    }
  }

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

  if (tupleCandidate !== undefined) {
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
  }

  if (isCodeMode) {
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
  }

  const rawV1 = isCodeMode
    ? unwrapSingleWrappedRecordInput(obj["vector1"])
    : obj["vector1"];
  const wrapped1 = extractWrappedVector(rawV1);
  if (wrapped1 !== undefined) {
    if (
      isCodeMode &&
      (obj["metric"] === undefined || obj["metric"] === null)
    ) {
      const wMetric1 = extractMetricFromWrappedVector(rawV1);
      if (wMetric1 !== undefined) obj["metric"] = wMetric1;
    }
    obj["vector1"] = wrapped1;
  }
  const rawV2 = isCodeMode
    ? unwrapSingleWrappedRecordInput(obj["vector2"])
    : obj["vector2"];
  const wrapped2 = extractWrappedVector(rawV2);
  if (wrapped2 !== undefined) {
    if (
      isCodeMode &&
      (obj["metric"] === undefined || obj["metric"] === null)
    ) {
      const wMetric2 = extractMetricFromWrappedVector(rawV2);
      if (wMetric2 !== undefined) obj["metric"] = wMetric2;
    }
    obj["vector2"] = wrapped2;
  }

  return obj;
};
