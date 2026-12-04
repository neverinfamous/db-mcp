/**
 * Direct MCP Constraint Analysis & Shared Direct Introspection Sanitizers
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isSetLike } from "../schema-container-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_CONSTRAINT_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-constraint-direct-input",
);

export const FORBIDDEN_ANALYSIS_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const CONSTRAINT_DIRECT_KEYS: readonly string[] = [
  "table",
  "checks",
  "excludeSystemTables",
];

export const hasForbiddenAnalysisOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_ANALYSIS_OWN_KEYS.has(key),
  );

export const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

export const isInvalidDirectArrayContainer = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean =>
  hasExtraContainerProperties(arr, true) ||
  hasForbiddenAnalysisOwnKeys(arr) ||
  seen.has(arr);

export const isDirtyDirectFlatArray = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (isInvalidDirectArrayContainer(arr, seen)) {
    return true;
  }
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
    const item = arr[i];
    if (
      isDirtyPrimitive(item) ||
      (typeof item === "number" && !Number.isFinite(item)) ||
      (typeof item === "object" && item !== null)
    ) {
      return true;
    }
  }
  return false;
};

export const defineCleanProperty = (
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

/** Convert JSON `null` to `undefined` for optional Direct MCP registration slots. */
export const directIntrospectionAnalysisNullToUndefined = (
  val: unknown,
): unknown => (val === null ? undefined : val);

/** Code Mode unwrapper for 1-element string containers on `sqlite_constraint_analysis.table`. */
export const unwrapSingleTableInput = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 1 && typeof arr[0] === "string") {
      return arr[0];
    }
  }
  return val;
};

/** Direct MCP preprocessor for `sqlite_constraint_analysis`. */
export const preprocessConstraintAnalysisDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAnalysisOwnKeys(rawVal)
  ) {
    return INVALID_CONSTRAINT_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_ANALYSIS_OWN_KEYS.has(k) ||
      isDirtyPrimitive(v) ||
      (typeof v === "number" && !Number.isFinite(v))
    ) {
      return INVALID_CONSTRAINT_DIRECT_INPUT;
    }
    if (typeof v === "object" && v !== null) {
      if (!Array.isArray(v) || isDirtyDirectFlatArray(v, seen)) {
        return INVALID_CONSTRAINT_DIRECT_INPUT;
      }
    }
    if (
      CONSTRAINT_DIRECT_KEYS.includes(k) &&
      (v === null || v === undefined)
    ) {
      continue;
    }
    defineCleanProperty(clean, k, v);
  }
  return clean;
};
