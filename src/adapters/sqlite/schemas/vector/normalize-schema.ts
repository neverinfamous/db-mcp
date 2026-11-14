/**
 * Vector Normalize Input Schemas (Part 5)
 * Separated from distance-and-normalize.ts for modular file-size discipline.
 */

import { z } from "zod";
import {
  coerceNumberArray,
  isMapInstance,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import {
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
} from "./helpers-strict.js";

export const VECTOR_NORMALIZE_ALIASES: Record<string, string> = {
  vec: "vector",
  v: "vector",
  embedding: "vector",
  values: "vector",
  data: "vector",
  input: "vector",
  normalized: "vector",
  original: "vector",
};

const NORMALIZE_ALLOWED_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector",
  ...Object.keys(VECTOR_NORMALIZE_ALIASES),
]);

const VectorNormalizeArrayField = z.array(z.number()).optional();

/**
 * Pure top-level ZodObject registration schema for sqlite_vector_normalize.
 * Exposes canonical and alias array parameters with descriptions and strict keys.
 */
export const VectorNormalizeSchema = z
  .object({
    vector: VectorNormalizeArrayField.describe("Vector to normalize"),
    vec: VectorNormalizeArrayField.describe("Alias for vector"),
    v: VectorNormalizeArrayField.describe("Alias for vector"),
    embedding: VectorNormalizeArrayField.describe("Alias for vector"),
    values: VectorNormalizeArrayField.describe("Alias for vector"),
    data: VectorNormalizeArrayField.describe("Alias for vector"),
    input: VectorNormalizeArrayField.describe("Alias for vector"),
    normalized: VectorNormalizeArrayField.describe("Alias for vector"),
    original: VectorNormalizeArrayField.describe("Alias for vector"),
  })
  .strict();

export const VectorNormalizePostPreprocessSchema = z
  .object({
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector to normalize"),
    ),
  })
  .strict();

const isPlainRecordObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const hasUnsafeOwnKeys = (obj: object): boolean =>
  Object.getOwnPropertySymbols(obj).length > 0 ||
  Object.prototype.hasOwnProperty.call(obj, "__proto__");

const mapToSafeRecord = (mapVal: Map<unknown, unknown>): unknown => {
  if (hasUnsafeOwnKeys(mapVal)) {
    return INVALID_VECTOR_INPUT;
  }
  const entries: [string, unknown][] = [];
  for (const [key, value] of mapVal.entries()) {
    if (typeof key !== "string" || key === "__proto__") {
      return INVALID_VECTOR_INPUT;
    }
    entries.push([key, value]);
  }
  return Object.fromEntries(entries);
};

const copySafePlainRecord = (obj: object): unknown => {
  if (hasUnsafeOwnKeys(obj)) {
    return INVALID_VECTOR_INPUT;
  }
  return Object.fromEntries(Object.entries(obj));
};

const isSetInstance = (v: unknown): v is Set<unknown> => v instanceof Set;

const unwrapSingleWrappedRecordInput = (v: unknown): unknown => {
  if (Array.isArray(v) || isSetInstance(v)) {
    const arr = Array.isArray(v) ? v : Array.from(v);
    if (arr.length === 1 && !isVectorLikeValue(arr[0])) {
      return unwrapSingleWrappedRecordInput(arr[0]);
    }
  }
  return v;
};

const unwrapNestedVectorRecord = (candidate: unknown): unknown => {
  const unwrapped = unwrapSingleWrappedRecordInput(candidate);
  if (isMapInstance(unwrapped)) {
    return mapToSafeRecord(unwrapped);
  }
  if (isPlainRecordObject(unwrapped) && !isVectorLikeValue(unwrapped)) {
    return copySafePlainRecord(unwrapped);
  }
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsedInner: unknown = JSON.parse(trimmed);
        if (
          hasInvalidVectorInputValue(parsedInner, {
            allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
          })
        ) {
          return INVALID_VECTOR_INPUT;
        }
        if (isPlainRecordObject(parsedInner)) {
          return copySafePlainRecord(parsedInner);
        }
      } catch {
        // Keep raw string so Zod reports vector array validation error
      }
    }
  }
  return undefined;
};

const RESULT_ENVELOPE_KEYS = new Set([
  "success",
  "vector",
  "normalized",
  "original",
  "originalMagnitude",
]);

const isNormalizeResultEnvelope = (
  record: Record<string, unknown>,
): boolean => {
  const hasVector =
    Object.prototype.hasOwnProperty.call(record, "normalized") ||
    Object.prototype.hasOwnProperty.call(record, "vector");
  if (record["success"] !== true || !hasVector) {
    return false;
  }
  const keys = Object.keys(record);
  if (!keys.every((k) => RESULT_ENVELOPE_KEYS.has(k))) {
    return false;
  }
  const orig = record["original"];
  const origMag = record["originalMagnitude"];
  return (
    orig !== undefined &&
    isVectorLikeValue(orig) &&
    (origMag === undefined || typeof origMag === "number")
  );
};

const extractEnvelopeVector = (record: Record<string, unknown>): unknown =>
  Object.prototype.hasOwnProperty.call(record, "normalized")
    ? record["normalized"]
    : record["vector"];

const unwrapVectorNormalizeInput = (val: unknown): unknown => {
  let rootVal: unknown = unwrapSingleWrappedRecordInput(val);

  if (isMapInstance(rootVal)) {
    const converted = mapToSafeRecord(rootVal);
    if (converted === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    rootVal = converted;
  } else if (typeof rootVal === "string") {
    const trimmed = rootVal.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          hasInvalidVectorInputValue(parsed, {
            allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
          })
        ) {
          return INVALID_VECTOR_INPUT;
        }
        rootVal = parsed;
      } catch {
        return val;
      }
    }
  }

  if (!isPlainRecordObject(rootVal)) {
    return rootVal;
  }

  const copied = copySafePlainRecord(rootVal);
  if (copied === INVALID_VECTOR_INPUT || !isPlainRecordObject(copied)) {
    return copied;
  }

  // [INVARIANT]: Code Mode single-arg wrapping may pass `{ vector: <record|Map|JSON> }`;
  // unwrap only when `vector` is the sole key so conflicting outer+inner keys fail strictly.
  if (
    Object.keys(copied).length === 1 &&
    Object.prototype.hasOwnProperty.call(copied, "vector")
  ) {
    const nestedRecord = unwrapNestedVectorRecord(copied["vector"]);
    if (nestedRecord !== undefined) {
      if (isPlainRecordObject(nestedRecord) && isNormalizeResultEnvelope(nestedRecord)) {
        return { vector: extractEnvelopeVector(nestedRecord) };
      }
      return nestedRecord;
    }
  }

  // Allow chaining a prior sqlite_vector_normalize result `{ success: true, original, normalized, originalMagnitude? }`.
  if (isNormalizeResultEnvelope(copied)) {
    return { vector: extractEnvelopeVector(copied) };
  }

  return copied;
};

/**
 * Full preprocessing + strict validation schema for sqlite_vector_normalize handlers and Code Mode.
 */
export const VectorNormalizeValidationSchema = z.preprocess(
  (val) =>
    preprocessStrictVectorParams(val, {
      aliasMap: VECTOR_NORMALIZE_ALIASES,
      unwrap: unwrapVectorNormalizeInput,
      allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
    }),
  VectorNormalizePostPreprocessSchema,
);

export type VectorNormalizeInput = z.infer<
  typeof VectorNormalizePostPreprocessSchema
>;
