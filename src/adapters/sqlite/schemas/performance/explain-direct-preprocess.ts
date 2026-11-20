/**
 * Direct MCP Input Preprocessors for `sqlite_explain_query` and `sqlite_query_cost`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/performance/queries-and-indexes.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_EXPLAIN_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-explain-direct-input",
);

export const FORBIDDEN_EXPLAIN_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const EXPLAIN_DIRECT_STRING_KEYS = new Set<string>([
  "query",
  "sql",
  "statement",
]);

const EXPLAIN_DIRECT_PARAM_KEYS = new Set<string>(["parameters", "params"]);

export const hasForbiddenExplainOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_EXPLAIN_OWN_KEYS.has(key),
  );

export const defineCleanExplainProperty = (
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

const isDirtyDirectPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" ||
  typeof val === "function" ||
  typeof val === "bigint";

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
    return Number.isFinite(val) ? val : INVALID_EXPLAIN_DIRECT_INPUT;
  }
  if (isDirtyDirectPrimitive(val)) {
    return INVALID_EXPLAIN_DIRECT_INPUT;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val) ||
      seen.has(val)
    ) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    seen.add(val);
    const out: unknown[] = [];
    for (let i = 0; i < val.length; i++) {
      if (!Object.hasOwn(val, String(i))) {
        seen.delete(val);
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      const sanitized = sanitizeDirectJsonValue(val[i], seen);
      if (sanitized === INVALID_EXPLAIN_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_EXPLAIN_DIRECT_INPUT;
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
      hasForbiddenExplainOwnKeys(val) ||
      seen.has(val)
    ) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    seen.add(val);
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_EXPLAIN_OWN_KEYS.has(k)) {
        seen.delete(val);
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      const sanitized = sanitizeDirectJsonValue(v, seen);
      if (sanitized === INVALID_EXPLAIN_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      defineCleanExplainProperty(clean, k, sanitized);
    }
    seen.delete(val);
    return clean;
  }
  return INVALID_EXPLAIN_DIRECT_INPUT;
};

const sanitizeDirectBindParams = (
  val: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (isDirtyDirectPrimitive(val)) {
    return INVALID_EXPLAIN_DIRECT_INPUT;
  }
  if (typeof val === "object" && val !== null) {
    if (!Array.isArray(val) && (!isPlainZeroArgObject(val) || !isRecord(val))) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    return sanitizeDirectJsonValue(val, seen);
  }
  return val;
};

/** Direct MCP preprocessor for `sqlite_explain_query` and `sqlite_query_cost`. */
export const preprocessExplainDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenExplainOwnKeys(rawVal)
  ) {
    return INVALID_EXPLAIN_DIRECT_INPUT;
  }
  const seen = new WeakSet();
  seen.add(rawVal);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_EXPLAIN_OWN_KEYS.has(k) || isDirtyDirectPrimitive(v)) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    if (EXPLAIN_DIRECT_STRING_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v === "object") {
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      defineCleanExplainProperty(clean, k, v);
      continue;
    }
    if (EXPLAIN_DIRECT_PARAM_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      const sanitized = sanitizeDirectBindParams(v, seen);
      if (sanitized === INVALID_EXPLAIN_DIRECT_INPUT) {
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      defineCleanExplainProperty(clean, k, sanitized);
      continue;
    }
    const sanitizedUnknown = sanitizeDirectJsonValue(v, seen);
    if (sanitizedUnknown === INVALID_EXPLAIN_DIRECT_INPUT) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    defineCleanExplainProperty(clean, k, sanitizedUnknown);
  }
  return clean;
};
