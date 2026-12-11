/**
 * Strict Runtime Type Guards & Blank-Override Helpers Extracted for Vector Helpers
 */

import { isAnyArrayBuffer, isMap, isSet } from "node:util/types";
import {
  hasForbiddenOwnKey,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";

export const UNSAFE_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function hasNonStandardProto(val: unknown): val is object {
  if (typeof val !== "object" || val === null) return false;
  const proto: unknown = Object.getPrototypeOf(val);
  return proto !== Object.prototype && proto !== Array.prototype && proto !== null;
}

/** Check if a value is a Set (including cross-realm Set instances). */
export function isVectorSetInstance(val: unknown): val is Set<unknown> {
  return val instanceof Set || (hasNonStandardProto(val) && isSet(val));
}

/** Check if a value is any TypedArray, Buffer, DataView, ArrayBuffer, or SharedArrayBuffer. */
export function isVectorTypedArrayOrBinary(val: unknown): boolean {
  if (!hasNonStandardProto(val)) {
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
  if (allowArrayIndices && Array.isArray(val)) {
    if (hasForbiddenOwnKey(val)) return true;
    const ownNames = Object.getOwnPropertyNames(val);
    if (ownNames.length !== val.length + 1) return true;
    for (let i = 0; i < val.length; i++) {
      if (!(i in val)) return true;
    }
    return false;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  if (!allowArrayIndices) {
    return ownNames.length > 0;
  }
  const len =
    "length" in val && typeof val.length === "number" ? val.length : 0;
  for (const key of ownNames) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return true;
    if (!isCanonicalArrayIndex(key, len)) return true;
  }
  return false;
}

export function hasUnsafePlainObjectKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val)
  );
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
  return val instanceof Map || (hasNonStandardProto(val) && isMap(val));
}
