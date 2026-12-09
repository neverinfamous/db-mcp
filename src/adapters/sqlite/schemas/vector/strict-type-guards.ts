/**
 * Strict Runtime Type Guards & Blank-Override Helpers Extracted for Vector Helpers
 */

import { isAnyArrayBuffer, isMap, isSet } from "node:util/types";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";

export const UNSAFE_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** Check if a value is a Set (including cross-realm Set instances). */
export function isVectorSetInstance(val: unknown): val is Set<unknown> {
  return val instanceof Set || isSet(val);
}

/** Check if a value is any TypedArray, Buffer, DataView, ArrayBuffer, or SharedArrayBuffer. */
export function isVectorTypedArrayOrBinary(val: unknown): boolean {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  return ArrayBuffer.isView(val) || isAnyArrayBuffer(val);
}

export function isCleanMetadataBlob(val: unknown): boolean {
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

export function hasUnsafeContainerOwnKeys(
  val: object,
  allowArrayIndices: boolean,
): boolean {
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return true;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  if (!allowArrayIndices) {
    return ownNames.length > 0;
  }
  const allowLengthProp = Array.isArray(val);
  const len = allowLengthProp
    ? val.length
    : "length" in val && typeof val.length === "number"
      ? val.length
      : 0;
  for (const key of ownNames) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return true;
    if (allowLengthProp && key === "length") continue;
    if (!isCanonicalArrayIndex(key, len)) return true;
  }
  return false;
}

export function hasUnsafePlainObjectKeys(val: object): boolean {
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return true;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  for (const k of ownNames) {
    if (UNSAFE_OBJECT_KEYS.has(k)) {
      return true;
    }
  }
  return false;
}

export function hasBlankCanonicalOverride(
  val: unknown,
  aliasMap: Record<string, string>,
): boolean {
  if (!isPlainZeroArgObject(val)) return false;
  for (const alias in val) {
    if (!Object.hasOwn(val, alias) || val[alias] === undefined) continue;
    const canonical = Object.hasOwn(aliasMap, alias)
      ? aliasMap[alias]
      : undefined;
    if (
      canonical !== undefined &&
      alias !== canonical &&
      Object.hasOwn(val, canonical) &&
      isBlankIdentifierValue(val[canonical])
    ) {
      return true;
    }
  }
  return false;
}

export function isVectorMapInstance(val: unknown): val is Map<unknown, unknown> {
  return val instanceof Map || isMap(val);
}
