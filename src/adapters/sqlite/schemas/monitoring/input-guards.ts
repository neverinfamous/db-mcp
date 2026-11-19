import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";

/** Sentinel returned when monitoring preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_MONITORING_INPUT = Symbol.for(
  "db-mcp.invalid-monitoring-input",
);

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const isMapInstance = (
  val: unknown,
): val is Iterable<[PropertyKey, unknown]> =>
  val instanceof Map ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Map]" &&
    Symbol.iterator in val);

export const isSetInstance = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Set]" &&
    Symbol.iterator in val);

export const toMonitoringList = (val: unknown): unknown[] | undefined => {
  if (Array.isArray(val)) {
    return Array.from<unknown>(val);
  }
  if (isSetInstance(val)) {
    return Array.from(val);
  }
  return undefined;
};

export const isBlankMonitoringDbString = (val: unknown): boolean => {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed === "") return true;
  return unquoteIdentifier(trimmed).trim() === "";
};

export const defineSafeMonitoringProp = (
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

export const hasDirtyMonitoringObjectMeta = (obj: object): boolean =>
  Object.getOwnPropertySymbols(obj).length > 0 ||
  Object.hasOwn(obj, "__proto__") ||
  Object.getOwnPropertyNames(obj).includes("__proto__");

export const hasDeepDirtyMonitoringValue = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (val === null || typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (seen.has(val)) {
    return true;
  }
  if (hasDirtyMonitoringObjectMeta(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDeepDirtyMonitoringValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDeepDirtyMonitoringValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        seen.delete(val);
        return true;
      }
      const k: unknown = entry[0];
      const v: unknown = entry[1];
      if (
        typeof k !== "string" ||
        k === "__proto__" ||
        hasDeepDirtyMonitoringValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val)) {
    seen.add(val);
    const dirty = Object.values(val).some((child) =>
      hasDeepDirtyMonitoringValue(child, seen),
    );
    seen.delete(val);
    return dirty;
  }
  return true;
};

export const extractCleanMonitoringMapObject = (
  mapVal: Iterable<[PropertyKey, unknown]>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (typeof k === "string" && k !== "__proto__") {
      defineSafeMonitoringProp(out, k, v);
    }
  }
  return out;
};

export const copyCleanMonitoringObject = (
  obj: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k !== "__proto__") {
      defineSafeMonitoringProp(out, k, v);
    }
  }
  return out;
};

/**
 * [INTENT] Validate Direct MCP object inputs literally while rejecting `null`,
 * arrays/Sets/Maps, non-plain prototypes, `Symbol` keys, own `__proto__`, and function/symbol values.
 */
export const preprocessDirectMonitoringObject = (
  val: unknown,
  invalidSentinel: symbol = INVALID_MONITORING_INPUT,
): unknown => {
  if (val === undefined) {
    return {};
  }
  if (!isPlainZeroArgObject(val) || hasDirtyMonitoringObjectMeta(val)) {
    return invalidSentinel;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v === "symbol" || typeof v === "function") {
      return invalidSentinel;
    }
    defineSafeMonitoringProp(clean, k, v);
  }
  return clean;
};
