/**
 * Direct MCP Validation Schema for Vector Part 6 (`sqlite_vector_distance`)
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode positional/tuple-swapping heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import { isMapInstance } from "./helpers-coercion.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import {
  coerceDirectVectorValues,
  hasBlankOrEmptyCanonicalOverride,
  hasInvalidDirectInputValue,
  hasUnsafeContainerKeys,
  hasUnsafePlainKeys,
  normalizeDirectVectorMetric,
} from "./direct-strict-guards.js";
import {
  extractWrappedVector,
  VECTOR_DISTANCE_ALIASES,
} from "./distance-helpers.js";

const DIRECT_DISTANCE_VECTOR_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector1",
  "vector2",
  "vector",
  "vec",
  "embedding",
  "values",
  "normalized",
  ...Object.keys(VECTOR_DISTANCE_ALIASES).filter(
    (k) =>
      VECTOR_DISTANCE_ALIASES[k] === "vector1" ||
      VECTOR_DISTANCE_ALIASES[k] === "vector2",
  ),
]);

const DIRECT_DISTANCE_VECTORS_KEYS: ReadonlySet<string> = new Set([
  "vectors",
  "pair",
  "items",
  "tuple",
]);

const DIRECT_DISTANCE_METRIC_KEYS: readonly string[] = [
  "metric",
  ...Object.entries(VECTOR_DISTANCE_ALIASES)
    .filter(([, target]) => target === "metric")
    .map(([alias]) => alias),
];

const DIRECT_DISTANCE_NON_NULL_VECTOR_KEYS: readonly string[] = [
  "vector1",
  "vector2",
  "vectors",
  ...Object.entries(VECTOR_DISTANCE_ALIASES)
    .filter(([, target]) => target !== "metric")
    .map(([alias]) => alias),
];

const DIRECT_DISTANCE_EMPTY_CANONICAL_KEYS = [
  "vector1",
  "vector2",
  "vectors",
  "metric",
] as const;

function hasConflictingDirectMetricNulls(
  record: Record<string, unknown>,
): boolean {
  let hasNullMetricKey = false;
  let hasNonNullMetricKey = false;
  for (const key of DIRECT_DISTANCE_METRIC_KEYS) {
    if (!(key in record)) continue;
    const val = record[key];
    if (val === null) {
      hasNullMetricKey = true;
    } else if (val !== undefined) {
      hasNonNullMetricKey = true;
    }
  }
  return hasNullMetricKey && hasNonNullMetricKey;
}

function hasInvalidDirectVectorsField(
  val: unknown,
  seen: WeakSet<object>,
): boolean {
  if (val === null || val === undefined) return false;
  if (isVectorTypedArrayOrBinary(val) || isVectorSetInstance(val) || isMapInstance(val)) {
    return true;
  }
  if (typeof val !== "object") {
    return typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean" && typeof val !== "bigint";
  }
  if (seen.has(val)) return true;
  if (Array.isArray(val)) {
    if (hasUnsafeContainerKeys(val, true)) return true;
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (
          !(i in val) ||
          hasInvalidDirectInputValue(val[i], {
            allowedBinaryKeys: DIRECT_DISTANCE_VECTOR_BINARY_KEYS,
            allowBinaryHere: true,
            seen,
          })
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  return hasInvalidDirectInputValue(val, {
    allowedBinaryKeys: DIRECT_DISTANCE_VECTOR_BINARY_KEYS,
    seen,
  });
}

function validateDirectDistanceRoot(
  val: unknown,
):
  | { kind: "passthrough"; value: unknown }
  | { kind: "plain"; record: Record<string, unknown> } {
  if (
    typeof val === "function" ||
    typeof val === "symbol" ||
    isVectorTypedArrayOrBinary(val)
  ) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }
  if (!isPlainZeroArgObject(val)) {
    if (
      typeof val === "object" &&
      val !== null &&
      !Array.isArray(val) &&
      !isVectorSetInstance(val) &&
      !isMapInstance(val)
    ) {
      return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
    }
    return { kind: "passthrough", value: val };
  }
  if (hasUnsafePlainKeys(val)) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }
  if (
    hasBlankOrEmptyCanonicalOverride(
      val,
      VECTOR_DISTANCE_ALIASES,
      DIRECT_DISTANCE_EMPTY_CANONICAL_KEYS,
    )
  ) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }
  if (
    DIRECT_DISTANCE_NON_NULL_VECTOR_KEYS.some((k) => val[k] === null) ||
    hasConflictingDirectMetricNulls(val)
  ) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }

  const seen = new WeakSet();
  seen.add(val);
  try {
    for (const [k, v] of Object.entries(val)) {
      if (DIRECT_DISTANCE_VECTORS_KEYS.has(k)) {
        if (hasInvalidDirectVectorsField(v, seen)) {
          return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
        }
        continue;
      }
      if (
        hasInvalidDirectInputValue(v, {
          allowedBinaryKeys: DIRECT_DISTANCE_VECTOR_BINARY_KEYS,
          allowBinaryHere: DIRECT_DISTANCE_VECTOR_BINARY_KEYS.has(k),
          seen,
        })
      ) {
        return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
      }
    }
  } finally {
    seen.delete(val);
  }
  return { kind: "plain", record: val };
}

function unwrapDirectWrappedVector(val: unknown): unknown {
  if (!isPlainZeroArgObject(val)) {
    return undefined;
  }
  const extracted = extractWrappedVector(val);
  if (extracted !== undefined) {
    if ("vector" in val && val["vector"] !== undefined && val["vector"] !== extracted) {
      return undefined;
    }
    return extracted;
  }
  return undefined;
}

function extractDirectVectorsPair(
  rawVectors: unknown,
): { kind: "invalid" } | { kind: "none" } | { kind: "pair"; pair: [unknown, unknown] } {
  let candidate: unknown = rawVectors;
  if (typeof rawVectors === "string") {
    const trimmed = rawVectors.trim();
    if (!(trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      return { kind: "none" };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        hasInvalidDirectInputValue(parsed, {
          allowedBinaryKeys: DIRECT_DISTANCE_VECTOR_BINARY_KEYS,
        })
      ) {
        return { kind: "invalid" };
      }
      candidate = parsed;
    } catch {
      return { kind: "none" };
    }
  }
  if (!Array.isArray(candidate) || candidate.length !== 2) {
    return { kind: "none" };
  }
  const first: unknown = candidate[0];
  const second: unknown = candidate[1];
  const isDirectPairSlot = (el: unknown): boolean =>
    Array.isArray(el) ||
    typeof el === "string" ||
    isVectorTypedArrayOrBinary(el) ||
    unwrapDirectWrappedVector(el) !== undefined;
  if (!isDirectPairSlot(first) || !isDirectPairSlot(second)) {
    return { kind: "none" };
  }
  return { kind: "pair", pair: [first, second] };
}

function preprocessDirectDistanceParams(val: unknown): unknown {
  const checked = validateDirectDistanceRoot(val);
  if (checked.kind === "passthrough") return checked.value;

  const moved = resolveAliasesMoved(checked.record, VECTOR_DISTANCE_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const cleaned = cleanupStrictVectorRecord(moved, VECTOR_DISTANCE_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));

  if (
    "vectors" in out &&
    out["vector1"] === undefined &&
    out["vector2"] === undefined
  ) {
    const pairResult = extractDirectVectorsPair(out["vectors"]);
    if (pairResult.kind === "invalid") {
      return INVALID_VECTOR_INPUT;
    }
    if (pairResult.kind === "pair") {
      out["vector1"] = pairResult.pair[0];
      out["vector2"] = pairResult.pair[1];
      Reflect.deleteProperty(out, "vectors");
    }
  }

  for (const key of ["vector1", "vector2"] as const) {
    const unwrapped = unwrapDirectWrappedVector(out[key]);
    if (unwrapped !== undefined) {
      out[key] = unwrapped;
    }
  }

  return out;
}

export const VectorDistanceDirectPostPreprocessSchema = z
  .object({
    vector1: z.preprocess(
      coerceDirectVectorValues,
      z.array(z.number()).min(1).describe("First vector"),
    ),
    vector2: z.preprocess(
      coerceDirectVectorValues,
      z.array(z.number()).min(1).describe("Second vector"),
    ),
    metric: z
      .preprocess(
        normalizeDirectVectorMetric,
        z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
      )
      .describe("Distance metric"),
  })
  .strict();

/**
 * Strict Direct MCP validation schema for `sqlite_vector_distance`
 * (zero Code Mode heuristics, enforces strict input hygiene).
 */
export const VectorDistanceDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectDistanceParams,
    INVALID_VECTOR_INPUT,
    VectorDistanceDirectPostPreprocessSchema,
  );
