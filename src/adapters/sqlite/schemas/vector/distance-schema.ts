/**
 * Vector Distance Input Schemas (Part 6)
 * Dual-schema separation:
 * - VectorDistanceSchema: pure top-level ZodObject (.strict()) for MCP tools/list.
 * - VectorDistanceValidationSchema: strict preprocessing + coercion for handlers & Code Mode.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { coerceNumberArray } from "./helpers-coercion.js";
import { normalizeVectorMetric } from "./helpers-id-meta.js";
import { normalizeDirectVectorMetric } from "./direct-strict-guards.js";
import {
  VectorDistanceDirectPostPreprocessSchema,
  VectorDistanceDirectValidationSchema,
} from "./direct-distance.js";
import {
  INVALID_VECTOR_INPUT,
  hasInvalidVectorInputValue,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";
import { VECTOR_DISTANCE_ALIASES } from "./distance-helpers.js";
import {
  hasInvalidDistanceMapKeys,
  hasInvalidDistanceRawValue,
  normalizeVectorDistanceInput,
  tryParseDistanceJsonRoot,
} from "./distance-normalize.js";

const POST_DISTANCE_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector1",
  "vector2",
]);

const DistanceVectorFieldSchema = z
  .union([
    z.array(z.number()).min(1),
    z.string(),
    z.record(z.string(), z.unknown()),
  ])
  .optional();

const DistanceVectorsPairFieldSchema = z
  .union([
    z.array(
      z.union([
        z.array(z.number()).min(1),
        z.string(),
        z.record(z.string(), z.unknown()),
      ]),
    ),
    z.string(),
  ])
  .optional();

const DistanceMetricFieldSchema = z.preprocess(
  normalizeDirectVectorMetric,
  z.enum(["cosine", "euclidean", "dot"]).optional(),
);

/**
 * Pure top-level ZodObject registration schema for sqlite_vector_distance.
 * Exposes canonical fields and all documented aliases with descriptions and `.strict()`.
 */
export const VectorDistanceSchema = z
  .object({
    vector1: DistanceVectorFieldSchema.describe(
      "First vector (required unless provided via an alias or vectors tuple)",
    ),
    v1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vec1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vector_1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vec_1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vectorA: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vector_a: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vecA: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vec_a: DistanceVectorFieldSchema.describe("Alias for vector1"),
    a: DistanceVectorFieldSchema.describe("Alias for vector1"),
    x: DistanceVectorFieldSchema.describe("Alias for vector1"),
    first: DistanceVectorFieldSchema.describe("Alias for vector1"),
    firstVector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    first_vector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    left: DistanceVectorFieldSchema.describe("Alias for vector1"),
    leftVector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    left_vector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    source: DistanceVectorFieldSchema.describe("Alias for vector1"),
    sourceVector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    source_vector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    from: DistanceVectorFieldSchema.describe("Alias for vector1"),
    fromVector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    from_vector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    embedding1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    embedding_1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    embeddingA: DistanceVectorFieldSchema.describe("Alias for vector1"),
    embedding_a: DistanceVectorFieldSchema.describe("Alias for vector1"),
    emb1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    emb_1: DistanceVectorFieldSchema.describe("Alias for vector1"),
    embA: DistanceVectorFieldSchema.describe("Alias for vector1"),
    emb_a: DistanceVectorFieldSchema.describe("Alias for vector1"),
    queryVector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    query_vector: DistanceVectorFieldSchema.describe("Alias for vector1"),
    vector2: DistanceVectorFieldSchema.describe(
      "Second vector (required unless provided via an alias or vectors tuple)",
    ),
    v2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vec2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vector_2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vec_2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vectorB: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vector_b: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vecB: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vec_b: DistanceVectorFieldSchema.describe("Alias for vector2"),
    b: DistanceVectorFieldSchema.describe("Alias for vector2"),
    y: DistanceVectorFieldSchema.describe("Alias for vector2"),
    second: DistanceVectorFieldSchema.describe("Alias for vector2"),
    secondVector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    second_vector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    right: DistanceVectorFieldSchema.describe("Alias for vector2"),
    rightVector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    right_vector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    target: DistanceVectorFieldSchema.describe("Alias for vector2"),
    targetVector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    target_vector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    to: DistanceVectorFieldSchema.describe("Alias for vector2"),
    toVector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    to_vector: DistanceVectorFieldSchema.describe("Alias for vector2"),
    embedding2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    embedding_2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    embeddingB: DistanceVectorFieldSchema.describe("Alias for vector2"),
    embedding_b: DistanceVectorFieldSchema.describe("Alias for vector2"),
    emb2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    emb_2: DistanceVectorFieldSchema.describe("Alias for vector2"),
    embB: DistanceVectorFieldSchema.describe("Alias for vector2"),
    emb_b: DistanceVectorFieldSchema.describe("Alias for vector2"),
    vectors: DistanceVectorsPairFieldSchema.describe(
      "Pair of vectors [vector1, vector2] (alternative to vector1 and vector2)",
    ),
    pair: DistanceVectorsPairFieldSchema.describe("Alias for vectors"),
    items: DistanceVectorsPairFieldSchema.describe("Alias for vectors"),
    tuple: DistanceVectorsPairFieldSchema.describe("Alias for vectors"),
    metric: DistanceMetricFieldSchema.describe(
      "Distance metric: cosine (default), euclidean, or dot",
    ),
    distanceMetric: DistanceMetricFieldSchema.describe("Alias for metric"),
    similarityMetric: DistanceMetricFieldSchema.describe("Alias for metric"),
    distance_metric: DistanceMetricFieldSchema.describe("Alias for metric"),
    similarity_metric: DistanceMetricFieldSchema.describe("Alias for metric"),
    type: DistanceMetricFieldSchema.describe("Alias for metric"),
    method: DistanceMetricFieldSchema.describe("Alias for metric"),
    algorithm: DistanceMetricFieldSchema.describe("Alias for metric"),
    algo: DistanceMetricFieldSchema.describe("Alias for metric"),
    mode: DistanceMetricFieldSchema.describe("Alias for metric"),
    measure: DistanceMetricFieldSchema.describe("Alias for metric"),
  })
  .strict();

export const VectorDistancePostPreprocessSchema = z
  .object({
    vector1: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("First vector"),
    ),
    vector2: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Second vector"),
    ),
    metric: z
      .preprocess(
        normalizeVectorMetric,
        z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
      )
      .describe("Distance metric"),
  })
  .strict();

const preprocessStrictVectorDistance = (
  val: unknown,
  isCodeMode: boolean,
): unknown => {
  const candidate = isCodeMode ? tryParseDistanceJsonRoot(val) : val;
  if (hasInvalidDistanceRawValue(candidate)) {
    return INVALID_VECTOR_INPUT;
  }

  const normalized = normalizeVectorDistanceInput(candidate, isCodeMode);
  if (normalized === INVALID_VECTOR_INPUT) {
    return INVALID_VECTOR_INPUT;
  }
  if (
    typeof normalized === "function" ||
    typeof normalized === "symbol" ||
    isVectorTypedArrayOrBinary(normalized)
  ) {
    return INVALID_VECTOR_INPUT;
  }
  if (!isPlainZeroArgObject(normalized)) {
    return normalized;
  }
  if (
    Object.getOwnPropertySymbols(normalized).length > 0 ||
    Object.prototype.hasOwnProperty.call(normalized, "__proto__")
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const cleaned: Record<string, unknown> = Object.fromEntries(
    Object.entries(normalized),
  );
  for (const [alias, canonical] of Object.entries(VECTOR_DISTANCE_ALIASES)) {
    if (
      alias !== canonical &&
      alias in cleaned &&
      cleaned[alias] === undefined
    ) {
      Reflect.deleteProperty(cleaned, alias);
    }
  }

  // [INVARIANT] After unwrapping/normalization, only vector1 and vector2 allow
  // binary TypedArray/Buffer/DataView/ArrayBuffer values; metric and any other
  // keys reject binary or non-plain objects cleanly.
  for (const [key, fieldVal] of Object.entries(cleaned)) {
    if (key === "vector1" || key === "vector2") {
      if (
        hasInvalidVectorInputValue(fieldVal, {
          allowedBinaryKeys: POST_DISTANCE_BINARY_KEYS,
          allowBinaryAtCurrentNode: true,
        }) ||
        hasInvalidDistanceMapKeys(fieldVal)
      ) {
        return INVALID_VECTOR_INPUT;
      }
    } else if (
      isVectorTypedArrayOrBinary(fieldVal) ||
      (typeof fieldVal === "object" &&
        fieldVal !== null &&
        hasInvalidVectorInputValue(fieldVal, {
          allowedBinaryKeys: POST_DISTANCE_BINARY_KEYS,
          allowBinaryAtCurrentNode: false,
        })) ||
      hasInvalidDistanceMapKeys(fieldVal)
    ) {
      return INVALID_VECTOR_INPUT;
    }
  }

  return cleaned;
};

function createVectorDistanceValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorDistancePostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) => preprocessStrictVectorDistance(val, isCodeMode),
    INVALID_VECTOR_INPUT,
    VectorDistancePostPreprocessSchema,
  );
}

/**
 * Full preprocessing + strict validation schema for sqlite_vector_distance Code Mode.
 */
export const VectorDistanceValidationSchema =
  createVectorDistanceValidationSchema(true);

export {
  VectorDistanceDirectPostPreprocessSchema,
  VectorDistanceDirectValidationSchema,
};

export type VectorDistanceInput = z.infer<
  typeof VectorDistancePostPreprocessSchema
>;
