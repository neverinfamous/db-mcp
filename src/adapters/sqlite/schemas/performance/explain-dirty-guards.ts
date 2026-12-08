/**
 * Dirty-Input Guards for `performance/explain-preprocess.ts`
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";
import {
  FORBIDDEN_EXPLAIN_OWN_KEYS,
  hasForbiddenExplainOwnKeys,
} from "./explain-direct-preprocess.js";

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

export const isIterableObject = (
  val: unknown,
): val is object & Iterable<unknown> =>
  typeof val === "object" && val !== null && Symbol.iterator in val;

const getValidDateTimestamp = (val: unknown): number | undefined => {
  if (typeof val !== "object" || val === null) return undefined;
  try {
    return Date.prototype.getTime.call(val);
  } catch {
    return undefined;
  }
};

const isArrayBufferInstance = (val: unknown): boolean => {
  if (val instanceof ArrayBuffer) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(
      ArrayBuffer.prototype,
      "byteLength",
    );
    return typeof desc?.get === "function" && typeof desc.get.call(val) === "number";
  } catch {
    return false;
  }
};

export const isUint8ArrayLike = (val: unknown): boolean =>
  val instanceof Uint8Array ||
  (ArrayBuffer.isView(val) &&
    Object.prototype.toString.call(val) === "[object Uint8Array]");

export const isDataViewLike = (val: unknown): boolean =>
  val instanceof DataView ||
  (ArrayBuffer.isView(val) &&
    Object.prototype.toString.call(val) === "[object DataView]");

export const isNumericTypedArray = (
  val: unknown,
): val is ArrayBufferView & Iterable<unknown> =>
  ArrayBuffer.isView(val) &&
  !isDataViewLike(val) &&
  !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
  !isUint8ArrayLike(val) &&
  isIterableObject(val);

const hasDirtyExplainArray = (
  val: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, true)) return true;
  seen.add(val);
  for (let i = 0; i < val.length; i++) {
    if (!Object.hasOwn(val, String(i)) || hasDirtyCodeModeValue(val[i], seen)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyExplainSet = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  for (const item of val) {
    if (hasDirtyCodeModeValue(item, seen)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyExplainMap = (
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length < 2) {
      seen.delete(val);
      return true;
    }
    const rawKey: unknown = entry[0];
    const entryVal: unknown = entry[1];
    if (
      typeof rawKey !== "string" ||
      FORBIDDEN_EXPLAIN_OWN_KEYS.has(rawKey) ||
      hasDirtyCodeModeValue(entryVal, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

export const hasDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean"
  ) {
    return false;
  }
  if (typeof val === "number") return !Number.isFinite(val);
  if (typeof val === "bigint") {
    return val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64;
  }
  if (typeof val === "symbol" || typeof val === "function" || typeof val !== "object") {
    return true;
  }
  if (seen.has(val) || hasForbiddenExplainOwnKeys(val)) {
    return true;
  }
  const dateTs = getValidDateTimestamp(val);
  if (dateTs !== undefined) {
    return Number.isNaN(dateTs) || hasExtraContainerProperties(val, false);
  }
  if (isArrayBufferInstance(val) || isDataViewLike(val)) {
    return hasExtraContainerProperties(val, false);
  }
  if (ArrayBuffer.isView(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    if (isNumericTypedArray(val)) {
      for (const item of val) {
        if (hasDirtyCodeModeValue(item, seen)) return true;
      }
    }
    return false;
  }
  if (Array.isArray(val)) return hasDirtyExplainArray(val, seen);
  if (isSetLike(val)) return hasDirtyExplainSet(val, seen);
  if (isMapLike(val)) return hasDirtyExplainMap(val, seen);
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_EXPLAIN_OWN_KEYS.has(k) ||
      hasDirtyCodeModeValue(val[k], seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};
