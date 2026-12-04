/**
 * Direct MCP Input Preprocessors for `sqlite_index_audit` and `sqlite_query_plan`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/introspection/performance.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP or Code Mode preprocessing rejects non-plain objects or dirty values. */
export const INVALID_PERFORMANCE_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-performance-direct-input",
);

const FORBIDDEN_PERFORMANCE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const QUERY_PLAN_DIRECT_KEYS = new Set<string>(["sql", "query", "parameters"]);

const INDEX_AUDIT_DIRECT_SCALAR_KEYS = new Set<string>([
  "table",
  "schema",
  "excludeSystemTables",
  "minSeverity",
  "recommendComposite",
]);

const hasForbiddenPerformanceOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_PERFORMANCE_OWN_KEYS.has(key),
  );

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

const defineCleanProperty = (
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
export const directPerformanceNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const sanitizeDirectJsonValue = (
  val: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean"
  ) {
    return val;
  }
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  if (isDirtyPrimitive(val)) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenPerformanceOwnKeys(val) ||
      seen.has(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    seen.add(val);
    const out: unknown[] = [];
    for (const item of val) {
      const sanitized = sanitizeDirectJsonValue(item, seen);
      if (sanitized === INVALID_PERFORMANCE_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      out.push(sanitized);
    }
    seen.delete(val);
    return out;
  }
  if (typeof val === "object") {
    if (
      !isPlainZeroArgObject(val) ||
      !isRecord(val) ||
      hasForbiddenPerformanceOwnKeys(val) ||
      seen.has(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    seen.add(val);
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_PERFORMANCE_OWN_KEYS.has(k)) {
        seen.delete(val);
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      const sanitized = sanitizeDirectJsonValue(v, seen);
      if (sanitized === INVALID_PERFORMANCE_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, sanitized);
    }
    seen.delete(val);
    return clean;
  }
  return INVALID_PERFORMANCE_DIRECT_INPUT;
};

const sanitizeDirectBindParams = (
  val: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (isDirtyPrimitive(val)) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  if (typeof val === "object" && val !== null) {
    if (!Array.isArray(val) && (!isPlainZeroArgObject(val) || !isRecord(val))) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return sanitizeDirectJsonValue(val, seen);
  }
  return val;
};

/** Direct MCP preprocessor for `sqlite_query_plan`. */
export const preprocessQueryPlanDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenPerformanceOwnKeys(rawVal)
  ) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  const seen = new WeakSet();
  seen.add(rawVal);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_PERFORMANCE_OWN_KEYS.has(k) || isDirtyPrimitive(v)) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    if (QUERY_PLAN_DIRECT_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (k === "parameters") {
        const sanitized = sanitizeDirectBindParams(v, seen);
        if (sanitized === INVALID_PERFORMANCE_DIRECT_INPUT) {
          return INVALID_PERFORMANCE_DIRECT_INPUT;
        }
        defineCleanProperty(clean, k, sanitized);
        continue;
      }
      if (typeof v === "object") {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, v);
      continue;
    }
    const sanitizedUnknown = sanitizeDirectJsonValue(v, seen);
    if (sanitizedUnknown === INVALID_PERFORMANCE_DIRECT_INPUT) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, sanitizedUnknown);
  }
  return clean;
};

const sanitizeDirectQueryItem = (
  item: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (isDirtyPrimitive(item)) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  if (typeof item !== "object" || item === null) {
    return item;
  }
  if (
    !isPlainZeroArgObject(item) ||
    !isRecord(item) ||
    hasForbiddenPerformanceOwnKeys(item) ||
    seen.has(item)
  ) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  seen.add(item);
  const cleanItem: Record<string, unknown> = {};
  for (const [ik, iv] of Object.entries(item)) {
    if (FORBIDDEN_PERFORMANCE_OWN_KEYS.has(ik) || isDirtyPrimitive(iv)) {
      seen.delete(item);
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    if (ik === "parameters") {
      if (iv === null || iv === undefined) {
        continue;
      }
      const sanitizedParams = sanitizeDirectBindParams(iv, seen);
      if (sanitizedParams === INVALID_PERFORMANCE_DIRECT_INPUT) {
        seen.delete(item);
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      defineCleanProperty(cleanItem, ik, sanitizedParams);
      continue;
    }
    if (ik === "sql") {
      if (typeof iv === "object" && iv !== null) {
        seen.delete(item);
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      defineCleanProperty(cleanItem, ik, iv);
      continue;
    }
    const sanitizedExtra = sanitizeDirectJsonValue(iv, seen);
    if (sanitizedExtra === INVALID_PERFORMANCE_DIRECT_INPUT) {
      seen.delete(item);
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    defineCleanProperty(cleanItem, ik, sanitizedExtra);
  }
  seen.delete(item);
  return cleanItem;
};

/** Direct MCP preprocessor for `sqlite_index_audit`. */
export const preprocessIndexAuditDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenPerformanceOwnKeys(rawVal)
  ) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  const seen = new WeakSet();
  seen.add(rawVal);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_PERFORMANCE_OWN_KEYS.has(k) || isDirtyPrimitive(v)) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    if (INDEX_AUDIT_DIRECT_SCALAR_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v === "object") {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, v);
      continue;
    }
    if (k === "queriesToAnalyze") {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v !== "object") {
        defineCleanProperty(clean, k, v);
        continue;
      }
      if (
        !Array.isArray(v) ||
        hasExtraContainerProperties(v, true) ||
        hasForbiddenPerformanceOwnKeys(v) ||
        seen.has(v)
      ) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      seen.add(v);
      const cleanItems: unknown[] = [];
      for (const item of v) {
        const sanitizedItem = sanitizeDirectQueryItem(item, seen);
        if (sanitizedItem === INVALID_PERFORMANCE_DIRECT_INPUT) {
          seen.delete(v);
          return INVALID_PERFORMANCE_DIRECT_INPUT;
        }
        cleanItems.push(sanitizedItem);
      }
      seen.delete(v);
      defineCleanProperty(clean, k, cleanItems);
      continue;
    }
    const sanitizedUnknown = sanitizeDirectJsonValue(v, seen);
    if (sanitizedUnknown === INVALID_PERFORMANCE_DIRECT_INPUT) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, sanitizedUnknown);
  }
  return clean;
};
