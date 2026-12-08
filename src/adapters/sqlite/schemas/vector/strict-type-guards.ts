/**
 * Strict Runtime Type Guards & Blank-Override Helpers Extracted for Vector Helpers
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
import {
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
  isRawArrayBuffer,
} from "./helpers-coercion.js";

export const UNSAFE_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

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

export function hasUnsafePlainObjectKeys(val: object): boolean {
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
  for (const alias in aliasMap) {
    if (!Object.hasOwn(aliasMap, alias)) continue;
    const canonical = aliasMap[alias];
    if (
      canonical !== undefined &&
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
