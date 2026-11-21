/**
 * Vector Normalize Input Schemas (Part 5)
 * Separated from distance-and-normalize.ts for modular file-size discipline.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNumberArray,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isMapInstance,
  isNumericTypedArray,
  isVectorLikeValue,
} from "./helpers-coercion.js";
import {
  hasBlankCanonicalOverride,
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  isVectorTypedArrayOrBinary,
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

const coerceDirectNormalizeVector = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const normalized: unknown[] = [];
    for (const raw of val) {
      const item: unknown = raw;
      normalized.push(
        typeof item === "number" && Object.is(item, -0) ? 0 : item,
      );
    }
    return normalized;
  }
  if (
    isNumericTypedArray(val) ||
    isBigIntTypedArray(val) ||
    isBinaryBufferOrView(val)
  ) {
    return coerceNumberArray(val);
  }
  return val;
};

export const VectorNormalizePostPreprocessSchema = z
  .object({
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector to normalize"),
    ),
  })
  .strict();

export const VectorNormalizeDirectPostPreprocessSchema = z
  .object({
    vector: z.preprocess(
      coerceDirectNormalizeVector,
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

const UNSAFE_NORMALIZE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const hasUnsafeOwnKeys = (obj: object): boolean =>
  Object.getOwnPropertySymbols(obj).length > 0 ||
  Object.getOwnPropertyNames(obj).some((k) => UNSAFE_NORMALIZE_KEYS.has(k));

const mapToSafeRecord = (mapVal: Map<unknown, unknown>): unknown => {
  if (hasUnsafeOwnKeys(mapVal)) {
    return INVALID_VECTOR_INPUT;
  }
  const entries: [string, unknown][] = [];
  for (const [key, value] of mapVal.entries()) {
    if (typeof key !== "string" || UNSAFE_NORMALIZE_KEYS.has(key)) {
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

const tryParseNormalizeJsonRoot = (val: unknown): unknown => {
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

const cleanupConsumedNormalizeAliases = (val: unknown): unknown => {
  if (!isPlainZeroArgObject(val)) {
    return val;
  }
  const out = Object.fromEntries(Object.entries(val));
  for (const [alias, canonical] of Object.entries(VECTOR_NORMALIZE_ALIASES)) {
    if (alias !== canonical && alias in out && out[alias] === undefined) {
      Reflect.deleteProperty(out, alias);
    }
  }
  return out;
};

const hasInvalidNormalizeMapKeys = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val)) {
    return val.some((item) => hasInvalidNormalizeMapKeys(item));
  }
  if (isSetInstance(val)) {
    for (const item of val) {
      if (hasInvalidNormalizeMapKeys(item)) {
        return true;
      }
    }
    return false;
  }
  if (isMapInstance(val)) {
    for (const [k, v] of val.entries()) {
      if (typeof k !== "string" || UNSAFE_NORMALIZE_KEYS.has(k)) {
        return true;
      }
      if (hasInvalidNormalizeMapKeys(v)) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val)) {
    for (const v of Object.values(val)) {
      if (hasInvalidNormalizeMapKeys(v)) {
        return true;
      }
    }
  }
  return false;
};

const hasBlankOrEmptyCanonicalVectorOverride = (val: unknown): boolean => {
  if (hasBlankCanonicalOverride(val, VECTOR_NORMALIZE_ALIASES)) {
    return true;
  }
  if (!isPlainZeroArgObject(val)) {
    return false;
  }
  if (
    "vector" in val &&
    Array.isArray(val["vector"]) &&
    val["vector"].length === 0
  ) {
    return Object.keys(VECTOR_NORMALIZE_ALIASES).some(
      (alias) => alias in val && val[alias] !== undefined,
    );
  }
  return false;
};

const preprocessStrictVectorNormalize = (
  val: unknown,
  isCodeMode: boolean,
): unknown => {
  const candidate = isCodeMode ? tryParseNormalizeJsonRoot(val) : val;
  if (
    typeof candidate === "function" ||
    typeof candidate === "symbol" ||
    isVectorTypedArrayOrBinary(candidate) ||
    hasBlankOrEmptyCanonicalVectorOverride(candidate)
  ) {
    return INVALID_VECTOR_INPUT;
  }
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    (hasInvalidVectorInputValue(candidate, {
      allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
      allowTupleBinary: isCodeMode,
    }) ||
      hasInvalidNormalizeMapKeys(candidate))
  ) {
    return INVALID_VECTOR_INPUT;
  }

  if (!isCodeMode) {
    if (!isPlainZeroArgObject(candidate)) {
      return candidate;
    }
    const safeObj = copySafePlainRecord(candidate);
    if (safeObj === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    const moved = resolveAliasesMoved(safeObj, VECTOR_NORMALIZE_ALIASES);
    if (
      typeof moved === "object" &&
      moved !== null &&
      hasInvalidVectorInputValue(moved, {
        allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
      })
    ) {
      return INVALID_VECTOR_INPUT;
    }
    return cleanupConsumedNormalizeAliases(moved);
  }

  const movedInitial = resolveAliasesMoved(candidate, VECTOR_NORMALIZE_ALIASES);
  const unwrapped = unwrapVectorNormalizeInput(movedInitial);
  if (hasBlankOrEmptyCanonicalVectorOverride(unwrapped)) {
    return INVALID_VECTOR_INPUT;
  }
  const movedAfter = resolveAliasesMoved(unwrapped, VECTOR_NORMALIZE_ALIASES);
  if (
    isVectorTypedArrayOrBinary(movedAfter) ||
    (typeof movedAfter === "object" &&
      movedAfter !== null &&
      hasInvalidVectorInputValue(movedAfter, {
        allowedBinaryKeys: NORMALIZE_ALLOWED_BINARY_KEYS,
      }))
  ) {
    return INVALID_VECTOR_INPUT;
  }
  return cleanupConsumedNormalizeAliases(movedAfter);
};

/**
 * Full preprocessing + strict validation schema for sqlite_vector_normalize handlers in Code Mode.
 */
export const VectorNormalizeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessStrictVectorNormalize(val, true),
  INVALID_VECTOR_INPUT,
  VectorNormalizePostPreprocessSchema,
);

/**
 * Strict validation schema for Direct MCP sqlite_vector_normalize calls (no Code Mode heuristics).
 */
export const VectorNormalizeDirectValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessStrictVectorNormalize(val, false),
    INVALID_VECTOR_INPUT,
    VectorNormalizeDirectPostPreprocessSchema,
  );

export type VectorNormalizeInput = z.infer<
  typeof VectorNormalizePostPreprocessSchema
>;
