import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";

function isInvalidStatsMapKey(key: unknown): boolean {
  return (
    typeof key === "symbol" ||
    typeof key === "function" ||
    (typeof key === "object" && key !== null) ||
    FORBIDDEN_CORE_OWN_KEYS.has(String(key))
  );
}

function hasDeepDirtyStatsArray(
  val: readonly unknown[],
  allowContainers: boolean,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  try {
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyStatsValue(val[i], allowContainers, seen)
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDeepDirtyStatsSet(
  val: object & Iterable<unknown>,
  allowContainers: boolean,
  seen: WeakSet<object>,
): boolean {
  if (!allowContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  try {
    for (const item of val) {
      if (hasDeepDirtyStatsValue(item, allowContainers, seen)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDeepDirtyStatsMap(
  val: object & Iterable<[unknown, unknown]>,
  allowContainers: boolean,
  seen: WeakSet<object>,
): boolean {
  if (!allowContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  try {
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      if (
        isInvalidStatsMapKey(entry[0]) ||
        hasDeepDirtyStatsValue(entry[1], allowContainers, seen)
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDeepDirtyStatsRecord(
  val: Record<string, unknown>,
  allowContainers: boolean,
  seen: WeakSet<object>,
): boolean {
  seen.add(val);
  try {
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (
        FORBIDDEN_CORE_OWN_KEYS.has(k) ||
        hasDeepDirtyStatsValue(val[k], allowContainers, seen)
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
 * Recursively reject Symbols, functions, own `__proto__`/`constructor`/`prototype`,
 * cycles (`WeakSet`), sparse arrays, non-plain objects (`Date`, `RegExp`, `TypedArray`,
 * `ArrayBuffer`, `Error`, `URL`, etc.), dirty arrays/containers, and `Set`/`Map`
 * containers when `allowContainers` is false.
 */
export function hasDeepDirtyStatsValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) {
    return false;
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
  if (Array.isArray(val)) {
    return hasDeepDirtyStatsArray(val, allowContainers, seen);
  }
  if (isSetLike(val)) {
    return hasDeepDirtyStatsSet(val, allowContainers, seen);
  }
  if (isMapLike(val)) {
    return hasDeepDirtyStatsMap(val, allowContainers, seen);
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return hasDeepDirtyStatsRecord(val, allowContainers, seen);
  }
  return true;
}
