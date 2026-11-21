/**
 * Shared Strict Input Validation & Alias Cleanup Helpers for Vector Schemas
 *
 * Reusable across vector Parts 1-6 to:
 * - Reject non-plain JS objects (`Date`, `RegExp`, `Error`, `URL`, custom class instances),
 *   functions, symbols, `Symbol` own keys, own `"__proto__"` properties, and dirty
 *   `Array`/`Set`/`Map`/`TypedArray` containers with extra own properties.
 * - Reject TypedArrays / `ArrayBuffer` / `DataView` / `Buffer` on top-level inputs
 *   and string identifier/option fields while preserving intentional coercion on
 *   vector, numeric (`dimensions`), and ID fields (plus clean BLOB metadata values).
 * - Resolve & move aliases cleanly so `.strict()` schemas accept aliases and reject
 *   unknown or conflicting keys.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isMapInstance,
  isNumericTypedArray,
  isRawArrayBuffer,
} from "./helpers-coercion.js";
import { applyVectorTableScope } from "./helpers-id-meta.js";

/**
 * Sentinel returned by vector preprocessors when strict object/container/binary
 * validation fails so Zod produces a deterministic `VALIDATION_ERROR`.
 */
export const INVALID_VECTOR_INPUT = Symbol("INVALID_VECTOR_INPUT");

/**
 * Canonical + alias field names where TypedArray / `Buffer` / `DataView` /
 * `ArrayBuffer` values are intentionally coerced across vector Parts 1-6.
 */
export const VECTOR_BINARY_VALUE_KEYS: ReadonlySet<string> = new Set([
  // Vector fields
  "vector",
  "vec",
  "embedding",
  "queryVector",
  "query",
  "q",
  "vector1",
  "vector2",
  "v1",
  "v2",
  "vectors",
  // Numeric fields
  "dimensions",
  "dims",
  "dimension",
  "dim",
  // ID fields
  "id",
  "rowId",
  "row_id",
  "vectorId",
  "vector_id",
  "ids",
  "rowIds",
  "row_ids",
  "vectorIds",
  "vector_ids",
]);

/**
 * Metadata container keys whose nested property values may hold clean
 * `Buffer`/`Uint8Array` BLOB values while rejecting binary objects as the container itself.
 */
export const VECTOR_METADATA_CONTAINER_KEYS: ReadonlySet<string> = new Set([
  "metadata",
  "meta",
]);

const SCHEMA_ALIAS_KEYS = ["schema", "database", "db", "alias"] as const;

/** Check if a value is a Set (including cross-realm Set instances). */
export function isVectorSetInstance(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Set]")
  );
}

/** Check if a value is any TypedArray, Buffer, DataView, ArrayBuffer, or SharedArrayBuffer. */
export function isVectorTypedArrayOrBinary(val: unknown): boolean {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    isRawArrayBuffer(val) ||
    tag === "[object SharedArrayBuffer]" ||
    isNumericTypedArray(val) ||
    isBigIntTypedArray(val) ||
    isBinaryBufferOrView(val) ||
    ArrayBuffer.isView(val)
  );
}

function isCleanMetadataBlob(val: unknown): boolean {
  return (
    typeof val === "object" &&
    val !== null &&
    (Buffer.isBuffer(val) || val instanceof Uint8Array)
  );
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  const idx = Number(key);
  return (
    Number.isInteger(idx) &&
    idx >= 0 &&
    idx < length &&
    String(idx) === key
  );
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasUnsafeContainerOwnKeys(val: object, allowArrayIndices: boolean): boolean {
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return true;
  }
  if (hasExtraContainerProperties(val, allowArrayIndices)) {
    return true;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  if (ownNames.some((k) => UNSAFE_OBJECT_KEYS.has(k))) {
    return true;
  }
  if (!allowArrayIndices) {
    return ownNames.length > 0;
  }
  const len = Array.isArray(val)
    ? val.length
    : "length" in val && typeof val.length === "number"
      ? val.length
      : 0;
  const allowLengthProp = Array.isArray(val);
  for (const key of ownNames) {
    if (allowLengthProp && key === "length") {
      continue;
    }
    if (!isCanonicalArrayIndex(key, len)) {
      return true;
    }
  }
  return false;
}

function hasUnsafePlainObjectKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.getOwnPropertyNames(val).some((k) => UNSAFE_OBJECT_KEYS.has(k))
  );
}

export function hasBlankCanonicalOverride(
  val: unknown,
  aliasMap: Record<string, string>,
): boolean {
  if (!isPlainZeroArgObject(val)) return false;
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (
      alias !== canonical &&
      alias in val &&
      val[alias] !== undefined &&
      canonical in val &&
      isBlankIdentifierValue(val[canonical])
    ) {
      return true;
    }
  }
  return false;
}

export interface VectorStrictValidationOptions {
  /** True before tuple/Map unwrapping so positional tuples `[table, dims]` allow binary elements until field check. */
  allowTupleBinary?: boolean;
  /** True when inspecting a field known to accept TypedArrays/ArrayBuffers/DataViews/Buffers. */
  allowBinaryAtCurrentNode?: boolean;
  /** True when inspecting inside a `metadata` record where leaf BLOB `Buffer`/`Uint8Array` values are permitted. */
  insideMetadata?: boolean;
  /** Keys allowed to accept binary TypedArray/Buffer/ArrayBuffer/DataView values. */
  allowedBinaryKeys?: ReadonlySet<string>;
  /** Ancestor set for cycle detection. */
  seen?: WeakSet<object>;
}

/**
 * Recursively reject non-plain JS objects, cycles, sparse arrays, dirty containers,
 * `Symbol` keys, own `__proto__`/`constructor`/`prototype` keys, and disallowed binary values.
 */
export function hasInvalidVectorInputValue(
  val: unknown,
  options: VectorStrictValidationOptions = {},
): boolean {
  if (val === null || val === undefined) return false;
  const valType = typeof val;
  if (
    valType === "string" ||
    valType === "number" ||
    valType === "boolean" ||
    valType === "bigint"
  ) {
    return false;
  }
  if (valType !== "object") return true;

  const allowedBinaryKeys = options.allowedBinaryKeys ?? VECTOR_BINARY_VALUE_KEYS;
  const allowBinaryHere = options.allowBinaryAtCurrentNode === true;
  const insideMetadata = options.insideMetadata === true;
  const seen = options.seen ?? new WeakSet();
  if (seen.has(val)) return true;

  if (isVectorTypedArrayOrBinary(val)) {
    const isIndexed =
      ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      Object.prototype.toString.call(val) !== "[object DataView]";
    if (hasUnsafeContainerOwnKeys(val, isIndexed)) return true;
    if (allowBinaryHere) return false;
    return !(insideMetadata && isCleanMetadataBlob(val));
  }

  seen.add(val);
  try {
    if (Array.isArray(val)) {
      if (hasUnsafeContainerOwnKeys(val, true)) return true;
      const itemOpts: VectorStrictValidationOptions = {
        allowedBinaryKeys,
        allowBinaryAtCurrentNode: allowBinaryHere || options.allowTupleBinary === true,
        insideMetadata,
        seen,
      };
      for (let i = 0; i < val.length; i++) {
        if (!(i in val) || hasInvalidVectorInputValue(val[i], itemOpts)) return true;
      }
      return false;
    }

    if (isVectorSetInstance(val)) {
      if (hasUnsafeContainerOwnKeys(val, false)) return true;
      const itemOpts: VectorStrictValidationOptions = {
        allowedBinaryKeys,
        allowBinaryAtCurrentNode: allowBinaryHere || options.allowTupleBinary === true,
        insideMetadata,
        seen,
      };
      for (const item of val) {
        if (hasInvalidVectorInputValue(item, itemOpts)) return true;
      }
      return false;
    }

    if (isMapInstance(val)) {
      if (hasUnsafeContainerOwnKeys(val, false)) return true;
      for (const [k, v] of val.entries()) {
        if (
          (typeof k === "string" && UNSAFE_OBJECT_KEYS.has(k)) ||
          hasInvalidVectorInputValue(k, { allowedBinaryKeys, seen })
        ) {
          return true;
        }
        const keyStr = typeof k === "string" ? k : undefined;
        if (
          hasInvalidVectorInputValue(v, {
            allowedBinaryKeys,
            allowBinaryAtCurrentNode:
              allowBinaryHere || (keyStr !== undefined && allowedBinaryKeys.has(keyStr)),
            insideMetadata:
              insideMetadata || (keyStr !== undefined && VECTOR_METADATA_CONTAINER_KEYS.has(keyStr)),
            seen,
          })
        ) {
          return true;
        }
      }
      return false;
    }

    if (!isPlainZeroArgObject(val) || hasUnsafePlainObjectKeys(val)) return true;

    for (const [k, v] of Object.entries(val)) {
      if (
        hasInvalidVectorInputValue(v, {
          allowedBinaryKeys,
          allowBinaryAtCurrentNode: allowBinaryHere || allowedBinaryKeys.has(k),
          insideMetadata: insideMetadata || VECTOR_METADATA_CONTAINER_KEYS.has(k),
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

/**
 * Strip consumed alias keys whose value was `undefined` and clean `schema`
 * only when it was a valid string/null/undefined consumed by `applyVectorTableScope`.
 *
 * [INVARIANT] Non-string invalid `schema` values (e.g., `{ schema: 123 }` or
 * `{ database: 123 }`) are preserved so `.strict()` rejects them cleanly.
 */
export function cleanupStrictVectorRecord(
  val: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (!isPlainZeroArgObject(val)) {
    return val;
  }
  const out = Object.fromEntries(Object.entries(val));
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (alias !== canonical && alias in out && out[alias] === undefined) {
      Reflect.deleteProperty(out, alias);
    }
  }
  if (
    "schema" in out &&
    (typeof out["schema"] === "string" ||
      out["schema"] === null ||
      out["schema"] === undefined)
  ) {
    Reflect.deleteProperty(out, "schema");
  }
  return out;
}

/**
 * Run strict pre-validation, alias movement, tuple/Map unwrapping, table scoping,
 * and post-unwrap strict validation for vector Part 1-6 schemas.
 */
export function preprocessStrictVectorParams(
  val: unknown,
  options: {
    aliasMap: Record<string, string>;
    unwrap: (input: unknown) => unknown;
    allowedBinaryKeys?: ReadonlySet<string>;
    postUnwrapNormalize?: (record: Record<string, unknown>) => unknown;
    isCodeMode?: boolean;
  },
): unknown {
  const allowedBinaryKeys =
    options.allowedBinaryKeys ?? VECTOR_BINARY_VALUE_KEYS;

  // [INVARIANT] Check top-level raw input (and JSON-parsed strings) BEFORE
  // resolveAliases/Object.fromEntries can drop Symbol keys, extra container
  // properties, or `__proto__` assignments.
  const candidate = tryParseJsonString(val);
  if (
    isVectorTypedArrayOrBinary(candidate) ||
    hasBlankCanonicalOverride(candidate, options.aliasMap) ||
    (typeof candidate === "object" &&
      candidate !== null &&
      hasInvalidVectorInputValue(candidate, {
        allowedBinaryKeys,
        allowTupleBinary: true,
      }))
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const movedInitial = resolveAliasesMoved(candidate, options.aliasMap);
  const unwrapped = options.unwrap(movedInitial);
  if (hasBlankCanonicalOverride(unwrapped, options.aliasMap)) {
    return INVALID_VECTOR_INPUT;
  }
  const movedAfter = resolveAliasesMoved(unwrapped, options.aliasMap);

  // [INVARIANT] Validate unwrapped object (catches positional tuples placing a
  // TypedArray into `tableName` as well as JSON-stringified `"__proto__"` keys).
  if (
    isVectorTypedArrayOrBinary(movedAfter) ||
    (typeof movedAfter === "object" &&
      movedAfter !== null &&
      hasInvalidVectorInputValue(movedAfter, { allowedBinaryKeys }))
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const isCodeMode = options.isCodeMode ?? true;
  const scoped = applyVectorTableScope(movedAfter, isCodeMode);
  const movedFinal = resolveAliasesMoved(scoped, options.aliasMap);
  if (
    isVectorTypedArrayOrBinary(movedFinal) ||
    (typeof movedFinal === "object" &&
      movedFinal !== null &&
      hasInvalidVectorInputValue(movedFinal, { allowedBinaryKeys }))
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const cleaned = cleanupStrictVectorRecord(movedFinal, options.aliasMap);
  if (
    options.postUnwrapNormalize !== undefined &&
    isPlainZeroArgObject(cleaned)
  ) {
    const normalized = options.postUnwrapNormalize(cleaned);
    if (normalized === INVALID_VECTOR_INPUT) {
      return INVALID_VECTOR_INPUT;
    }
    return normalized;
  }
  return cleaned;
}

function tryParseJsonString(val: unknown): unknown {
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
}

/**
 * Extract an explicit non-empty `schema`/`database`/`db`/`alias` parameter after
 * unwrapping top-level tuples, `Map`s, `Set`s, and JSON strings so tools handle
 * `DATABASE_NOT_FOUND` consistently across all Code Mode and MCP input forms.
 */
export function extractExplicitVectorSchema(
  params: unknown,
  unwrap: (input: unknown) => unknown,
  aliasMap: Record<string, string>,
  isCodeMode = true,
): string | undefined {
  if (isVectorTypedArrayOrBinary(params)) {
    return undefined;
  }
  try {
    const parsedTop = tryParseJsonString(params);
    const movedInitial = resolveAliasesMoved(parsedTop, aliasMap);
    const unwrapped = unwrap(movedInitial);
    let resolved = resolveAliasesMoved(unwrapped, aliasMap);
    if (isCodeMode && isPlainZeroArgObject(resolved)) {
      const tableKey = aliasMap["table"] === "tableName" ? "tableName" : "table";
      if (typeof resolved[tableKey] === "string") {
        const parsedInner = tryParseJsonString(resolved[tableKey]);
        if (isPlainZeroArgObject(parsedInner)) {
          resolved = resolveAliasesMoved(parsedInner, aliasMap);
        }
      }
    }
    if (!isPlainZeroArgObject(resolved)) {
      return undefined;
    }
    for (const key of SCHEMA_ALIAS_KEYS) {
      const candidate = resolved[key];
      if (typeof candidate === "string" && candidate.trim() !== "") {
        return candidate.trim();
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

