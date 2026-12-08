import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel returned when monitoring preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_MONITORING_INPUT = Symbol.for(
  "db-mcp.invalid-monitoring-input",
);

/** Forbidden own property names rejected across Direct MCP and Code Mode monitoring inputs. */
export const FORBIDDEN_MONITORING_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const isMapInstance = (
  val: unknown,
): val is Iterable<[PropertyKey, unknown]> => {
  if (val instanceof Map) {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  try {
    Map.prototype.entries.call(val);
    return true;
  } catch {
    return false;
  }
};

export const isSetInstance = (val: unknown): val is Iterable<unknown> => {
  if (val instanceof Set) {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  try {
    Set.prototype.values.call(val);
    return true;
  } catch {
    return false;
  }
};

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
  Object.getOwnPropertyNames(obj).some((key) =>
    FORBIDDEN_MONITORING_OWN_KEYS.has(key),
  );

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
        FORBIDDEN_MONITORING_OWN_KEYS.has(k) ||
        hasDeepDirtyMonitoringValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    let dirty = false;
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (hasDeepDirtyMonitoringValue(val[k], seen)) {
        dirty = true;
        break;
      }
    }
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
    if (typeof k === "string" && !FORBIDDEN_MONITORING_OWN_KEYS.has(k)) {
      defineSafeMonitoringProp(out, k, v);
    }
  }
  return out;
};

export const copyCleanMonitoringObject = (
  obj: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if (!FORBIDDEN_MONITORING_OWN_KEYS.has(k)) {
      defineSafeMonitoringProp(out, k, obj[k]);
    }
  }
  return out;
};

/**
 * [INTENT] Validate Direct MCP object inputs literally while rejecting `null`,
 * arrays/Sets/Maps, non-plain prototypes, `Symbol` keys, own `__proto__`/`constructor`/`prototype`, and function/symbol values.
 */
export const preprocessDirectMonitoringObject = (
  val: unknown,
  invalidSentinel: symbol = INVALID_MONITORING_INPUT,
): unknown => {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDirtyMonitoringObjectMeta(val)
  ) {
    return invalidSentinel;
  }
  const clean: Record<string, unknown> = {};
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    const v = val[k];
    if (typeof v === "symbol" || typeof v === "function") {
      return invalidSentinel;
    }
    defineSafeMonitoringProp(clean, k, v);
  }
  return clean;
};
