/**
 * Dirty-Input Guards & Direct MCP Preprocessor for `sqlite_detect_bloat_risk` / `sqlite_detect_schema_risks`
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_RISK_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-risk-direct-input",
);

export const FORBIDDEN_RISK_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const DIRECT_RISK_DOC_KEYS = new Set<string>([
  "limit",
  "maxTables",
  "maxResults",
  "maxRows",
  "excludeSystemTables",
  "excludeSystem",
  "includeSystemTables",
  "includeSystem",
  "includeZeroRisk",
  "includeZero",
]);

export const defineCleanRiskProperty = (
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

const hasForbiddenRiskOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_RISK_OWN_KEYS.has(key),
  );

const hasDeepDirtyRiskSet = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  for (const item of val) {
    if (hasDeepDirtyRiskValue(item, true, seen)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDeepDirtyRiskMap = (
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) return true;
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
      FORBIDDEN_RISK_OWN_KEYS.has(k) ||
      hasDeepDirtyRiskValue(v, true, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

export const hasDeepDirtyRiskValue = (
  val: unknown,
  allowCodeModeContainers: boolean,
  seen: WeakSet<object> = new WeakSet(),
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      (!allowCodeModeContainers && typeof val === "bigint") ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenRiskOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyRiskValue(val[i], allowCodeModeContainers, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (allowCodeModeContainers && isSetLike(val)) {
    return hasDeepDirtyRiskSet(val, seen);
  }
  if (allowCodeModeContainers && isMapLike(val)) {
    return hasDeepDirtyRiskMap(val, seen);
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    let dirty = false;
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (
        FORBIDDEN_RISK_OWN_KEYS.has(k) ||
        hasDeepDirtyRiskValue(val[k], allowCodeModeContainers, seen)
      ) {
        dirty = true;
        break;
      }
    }
    seen.delete(val);
    return dirty;
  }
  return true;
};

/**
 * Direct MCP preprocessor for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`.
 * Rejects non-plain objects, containers, Symbols, own `__proto__`/`constructor`/`prototype`,
 * BigInt, functions, sparse arrays, cycles, and non-finite numbers, while omitting `null` on
 * documented optional fields and resolving documented aliases only when canonical keys are `undefined`.
 */
export const preprocessDetectRiskDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasDeepDirtyRiskValue(rawVal, false)
  ) {
    return INVALID_RISK_DIRECT_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const k in rawVal) {
    if (!Object.hasOwn(rawVal, k)) continue;
    const v = rawVal[k];
    if (DIRECT_RISK_DOC_KEYS.has(k) && (v === null || v === undefined)) {
      continue;
    }
    defineCleanRiskProperty(clean, k, v);
  }
  if (clean["limit"] === undefined) {
    const aliasLimit =
      clean["maxTables"] ?? clean["maxResults"] ?? clean["maxRows"];
    if (aliasLimit !== undefined) {
      defineCleanRiskProperty(clean, "limit", aliasLimit);
    }
  }
  if (
    clean["includeZeroRisk"] === undefined &&
    clean["includeZero"] !== undefined
  ) {
    defineCleanRiskProperty(clean, "includeZeroRisk", clean["includeZero"]);
  }
  return clean;
};
