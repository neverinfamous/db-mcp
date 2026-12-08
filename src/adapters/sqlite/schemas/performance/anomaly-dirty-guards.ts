/**
 * Shared Cycle-Safe Dirty-Input & Container Guards for `sqlite_detect_query_anomalies`
 *
 * Cycle-free companion module (imports only `utils/`). Validates Direct MCP
 * and Code Mode payloads against prototype pollution (`__proto__`/`constructor`/
 * `prototype`), Symbol keys/values, functions, cycles (`WeakSet`), dirty containers,
 * sparse arrays, non-finite numbers, and non-plain objects.
 */

import { Buffer } from "node:buffer";
import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

export const FORBIDDEN_ANOMALY_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const CONDITION_SLOT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

export const isAnomalySetLike = (
  val: unknown,
): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

export const isAnomalyMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

export const hasForbiddenAnomalyOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_ANOMALY_OWN_KEYS.has(key),
  );

export const defineCleanAnomalyProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

export const isDateVal = (val: object): val is Date =>
  val instanceof Date || Object.prototype.toString.call(val) === "[object Date]";

export const isByteViewOrBuffer = (val: object): boolean =>
  Buffer.isBuffer(val) ||
  val instanceof Uint8Array ||
  Object.prototype.toString.call(val) === "[object Uint8Array]";

export const isDataViewOrBuffer = (val: object): boolean =>
  val instanceof DataView ||
  Object.prototype.toString.call(val) === "[object DataView]" ||
  isArrayBuffer(val);

export const hasJsonForbiddenKeysDeep = (
  val: unknown,
  seen: WeakSet<object> = new WeakSet(),
): boolean => {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenAnomalyOwnKeys(val)) {
    return true;
  }
  seen.add(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      if (hasJsonForbiddenKeysDeep(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_ANOMALY_OWN_KEYS.has(k) ||
      hasJsonForbiddenKeysDeep(Reflect.get(val, k), seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

/** Reject Symbols, functions, BigInt, non-finite numbers, dirty/sparse arrays, non-plain objects, forbidden keys, and cycles. */
export const hasDeepDirtyNonConditionValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      typeof val === "bigint" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenAnomalyOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyNonConditionValue(val[i], seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_ANOMALY_OWN_KEYS.has(k) ||
      hasDeepDirtyNonConditionValue(val[k], seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyDirectConditionBindValue = (
  val: unknown,
  seen: WeakSet<object>,
  allowArrayBind: boolean,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val === "bigint") {
    return val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (
    seen.has(val) ||
    hasForbiddenAnomalyOwnKeys(val) ||
    isAnomalySetLike(val) ||
    isAnomalyMapLike(val)
  ) {
    return true;
  }
  if (isDateVal(val)) {
    return Object.keys(val).length > 0 || Number.isNaN(val.getTime());
  }
  if (isByteViewOrBuffer(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (isDataViewOrBuffer(val)) {
    return hasExtraContainerProperties(val, false);
  }
  if (Array.isArray(val)) {
    if (!allowArrayBind || hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDirtyDirectConditionBindValue(val[i], seen, false)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_ANOMALY_OWN_KEYS.has(k) ||
      hasDirtyDirectConditionBindValue(val[k], seen, true)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyDirectConditionItem = (
  item: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (
    typeof item !== "object" ||
    item === null ||
    Array.isArray(item) ||
    isAnomalySetLike(item) ||
    isAnomalyMapLike(item) ||
    hasForbiddenAnomalyOwnKeys(item) ||
    seen.has(item) ||
    !isPlainZeroArgObject(item) ||
    !isRecord(item)
  ) {
    return true;
  }
  seen.add(item);
  for (const k in item) {
    if (!Object.hasOwn(item, k)) continue;
    if (FORBIDDEN_ANOMALY_OWN_KEYS.has(k)) {
      seen.delete(item);
      return true;
    }
    const v = item[k];
    if (k === "value" || k === "val") {
      if (hasDirtyDirectConditionBindValue(v, seen, true)) {
        seen.delete(item);
        return true;
      }
    } else if (hasDeepDirtyNonConditionValue(v, seen)) {
      seen.delete(item);
      return true;
    }
  }
  seen.delete(item);
  return false;
};

const hasDirtyDirectConditionString = (val: string): boolean => {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (hasJsonForbiddenKeysDeep(parsed)) {
        return true;
      }
    } catch {
      // Non-JSON predicate string
    }
  }
  return false;
};

const hasDirtyDirectConditionArray = (
  val: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  for (let i = 0; i < val.length; i++) {
    if (
      !Object.hasOwn(val, String(i)) ||
      hasDirtyDirectConditionItem(val[i], seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

/** Reject Sets, Maps, Symbols, functions, dirty arrays, non-plain objects, forbidden keys, and cycles in Direct conditions. */
export const hasDirtyDirectConditionPayload = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "string") {
    return hasDirtyDirectConditionString(val);
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      typeof val === "bigint" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (
    seen.has(val) ||
    hasForbiddenAnomalyOwnKeys(val) ||
    isAnomalySetLike(val) ||
    isAnomalyMapLike(val)
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    return hasDirtyDirectConditionArray(val, seen);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (FORBIDDEN_ANOMALY_OWN_KEYS.has(k)) {
      seen.delete(val);
      return true;
    }
    const v = val[k];
    if (
      isRecord(v) &&
      !isDateVal(v) &&
      !isByteViewOrBuffer(v) &&
      !isDataViewOrBuffer(v) &&
      ("operator" in v || "op" in v)
    ) {
      if (hasDirtyDirectConditionItem(v, seen)) {
        seen.delete(val);
        return true;
      }
    } else if (hasDirtyDirectConditionBindValue(v, seen, true)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};
