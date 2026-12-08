/**
 * Shared Cycle-Safe Condition & Bind-Value Dirty-Input Guards
 *
 * Cycle-free pure helpers (no imports from `tools/` or `codemode/`).
 * Validates condition payloads and SQLite bind values for both Direct MCP
 * (`allowContainers = false`) and Code Mode (`allowContainers = true`),
 * rejecting non-plain prototypes, non-byte TypedArrays, dirty containers,
 * invalid Dates, Symbol keys/values, functions, cycles, and own
 * `__proto__` / `constructor` / `prototype` keys (including inside JSON strings).
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "./queries-direct-preprocess.js";

const CONDITION_DESCRIPTOR_KEYS = new Set<string>([
  "operator",
  "op",
  "value",
  "val",
  "isExpression",
]);

/** Return `true` if `val` is a `Set` (including cross-realm `Set` instances). */
export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Return `true` if `val` is a `Map` (including cross-realm `Map` instances). */
export const isMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

const isDateValue = (val: object): val is Date =>
  val instanceof Date || Object.prototype.toString.call(val) === "[object Date]";

const isUint8ArrayOrBuffer = (val: object): boolean =>
  Buffer.isBuffer(val) ||
  val instanceof Uint8Array ||
  Object.prototype.toString.call(val) === "[object Uint8Array]";

const isDataViewOrArrayBuffer = (val: object): boolean =>
  val instanceof DataView ||
  Object.prototype.toString.call(val) === "[object DataView]" ||
  isArrayBuffer(val);

const isDirtyBindableObject = (val: object): boolean | null => {
  if (isDateValue(val)) {
    return Object.keys(val).length > 0 || Number.isNaN(val.getTime());
  }
  if (isUint8ArrayOrBuffer(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (isDataViewOrArrayBuffer(val)) {
    return hasExtraContainerProperties(val, false);
  }
  return null;
};

const extractDirtyCheckedMapRecord = (
  val: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | null => {
  if (hasExtraContainerProperties(val, false) || hasForbiddenCoreOwnKeys(val)) {
    return null;
  }
  const out: Record<string, unknown> = {};
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      return null;
    }
    const key: unknown = entry[0];
    const value: unknown = entry[1];
    if (
      typeof key === "symbol" ||
      typeof key === "function" ||
      (typeof key === "object" && key !== null)
    ) {
      return null;
    }
    const keyStr = String(key);
    if (FORBIDDEN_CORE_OWN_KEYS.has(keyStr)) {
      return null;
    }
    Object.defineProperty(out, keyStr, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
};

const hasDirtyConditionSetBind = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
  allowBindableObject: boolean,
  allowArrayBind: boolean,
  allowContainers: boolean,
): boolean => {
  if (
    !allowContainers ||
    !allowBindableObject ||
    !allowArrayBind ||
    hasExtraContainerProperties(val, false)
  ) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (const item of val) {
    if (hasDirtyConditionBindValue(item, seen, true, false, allowContainers)) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

const hasDirtyConditionArrayBind = (
  val: unknown[],
  seen: WeakSet<object>,
  allowBindableObject: boolean,
  allowArrayBind: boolean,
  allowContainers: boolean,
): boolean => {
  if (hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (let i = 0; i < val.length; i++) {
    if (
      !(i in val) ||
      hasDirtyConditionBindValue(
        val[i],
        seen,
        allowBindableObject && allowArrayBind,
        false,
        allowContainers,
      )
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

/**
 * Return `true` when a condition bind value contains disallowed non-plain objects,
 * non-byte TypedArrays, dirty containers/Dates/Buffers, Symbols, functions, cycles,
 * or own `__proto__`/`constructor`/`prototype` keys.
 */
export const hasDirtyConditionBindValue = (
  val: unknown,
  seen: WeakSet<object>,
  allowBindableObject = true,
  allowArrayBind = true,
  allowContainers = false,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val === "bigint") {
    return !allowBindableObject;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val) || isMapLike(val)) {
    return true;
  }
  if (isSetLike(val)) {
    return hasDirtyConditionSetBind(
      val,
      seen,
      allowBindableObject,
      allowArrayBind,
      allowContainers,
    );
  }
  if (allowBindableObject) {
    const specialDirty = isDirtyBindableObject(val);
    if (specialDirty !== null) {
      return specialDirty;
    }
  }
  if (Array.isArray(val)) {
    return hasDirtyConditionArrayBind(
      val,
      seen,
      allowBindableObject,
      allowArrayBind,
      allowContainers,
    );
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      hasDirtyConditionBindValue(val[k], seen, false, false, allowContainers)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

const hasDirtyConditionObjectItem = (
  item: Record<string, unknown>,
  seen: WeakSet<object>,
  allowContainers: boolean,
): boolean => {
  seen.add(item);
  let dirty = false;
  for (const k in item) {
    if (!Object.hasOwn(item, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      dirty = true;
      break;
    }
    const isBindSlot = k === "value" || k === "val";
    if (
      hasDirtyConditionBindValue(
        item[k],
        seen,
        isBindSlot,
        isBindSlot,
        allowContainers,
      )
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(item);
  return dirty;
};

const isOperatorDescriptorRecord = (val: unknown): val is Record<string, unknown> => {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenCoreOwnKeys(val) ||
    (!("operator" in val) && !("op" in val))
  ) {
    return false;
  }
  const keys = Object.keys(val);
  return (
    keys.length > 0 && keys.every((k) => CONDITION_DESCRIPTOR_KEYS.has(k))
  );
};

const isDirtyConditionArrayElement = (
  item: unknown,
  seen: WeakSet<object>,
  allowContainers: boolean,
): boolean => {
  if (typeof item !== "object" || item === null || seen.has(item)) {
    return true;
  }
  if (isMapLike(item)) {
    if (!allowContainers) {
      return true;
    }
    const mapped = extractDirtyCheckedMapRecord(item);
    if (mapped === null) {
      return true;
    }
    seen.add(item);
    const itemDirty = hasDirtyConditionObjectItem(mapped, seen, allowContainers);
    seen.delete(item);
    return itemDirty;
  }
  return (
    Array.isArray(item) ||
    isSetLike(item) ||
    !isPlainZeroArgObject(item) ||
    !isRecord(item) ||
    hasForbiddenCoreOwnKeys(item) ||
    hasDirtyConditionObjectItem(item, seen, allowContainers)
  );
};

const hasDirtyConditionPayloadArray = (
  val: unknown[],
  seen: WeakSet<object>,
  allowContainers: boolean,
): boolean => {
  if (hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (let i = 0; i < val.length; i++) {
    if (
      !(i in val) ||
      isDirtyConditionArrayElement(val[i], seen, allowContainers)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

const hasDirtyConditionStringPayload = (
  val: string,
  seen: WeakSet<object>,
  allowContainers: boolean,
): boolean => {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) || isRecord(parsed)) {
        return hasDirtyConditionPayload(parsed, seen, allowContainers);
      }
    } catch {
      // Non-JSON string is treated as raw SQL WHERE expression
    }
  }
  return false;
};

/**
 * Return `true` when a condition payload (including JSON-encoded `{...}`/`[...]`)
 * contains dirty containers, cycles, non-plain objects, or forbidden own keys.
 */
export const hasDirtyConditionPayload = (
  val: unknown,
  seen: WeakSet<object>,
  allowContainers = false,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "string") {
    return hasDirtyConditionStringPayload(val, seen, allowContainers);
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (isSetLike(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    const dirty = hasDirtyConditionPayload(Array.from(val), seen, allowContainers);
    seen.delete(val);
    return dirty;
  }
  if (isMapLike(val)) {
    if (!allowContainers) {
      return true;
    }
    const mapped = extractDirtyCheckedMapRecord(val);
    if (mapped === null) {
      return true;
    }
    seen.add(val);
    const dirty = hasDirtyConditionPayload(mapped, seen, allowContainers);
    seen.delete(val);
    return dirty;
  }
  if (Array.isArray(val)) {
    return hasDirtyConditionPayloadArray(val, seen, allowContainers);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  if (
    "column" in val &&
    ("operator" in val || "op" in val || "value" in val || "val" in val)
  ) {
    return hasDirtyConditionObjectItem(val, seen, allowContainers);
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      dirty = true;
      break;
    }
    const child = val[k];
    if (
      isOperatorDescriptorRecord(child)
        ? hasDirtyConditionObjectItem(child, seen, allowContainers)
        : hasDirtyConditionBindValue(child, seen, true, true, allowContainers)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};
