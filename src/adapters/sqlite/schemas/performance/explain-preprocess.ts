/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_explain_query` and `sqlite_query_cost`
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

/** Sentinel emitted when Code Mode preprocessing rejects non-plain objects or dirty containers. */
export const INVALID_EXPLAIN_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-explain-code-mode-input",
);

const FORBIDDEN_EXPLAIN_OWN_KEYS = new Set<string>([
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

const EXPLAIN_CODE_MODE_QUERY_KEYS = [
  "query",
  "sql",
  "statement",
  "q",
  "sqlQuery",
  "sql_query",
] as const;

const EXPLAIN_CODE_MODE_PARAM_KEYS = [
  "parameters",
  "params",
  "values",
  "args",
  "queryParams",
  "query_params",
] as const;

const hasForbiddenExplainOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_EXPLAIN_OWN_KEYS.has(key),
  );

const isDirtyDirectPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" ||
  typeof val === "function" ||
  typeof val === "bigint";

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

const isIterableObject = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" && val !== null && Symbol.iterator in val;

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set ||
  (isIterableObject(val) &&
    Object.prototype.toString.call(val) === "[object Set]");

const isMapLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Map ||
  (isIterableObject(val) &&
    Object.prototype.toString.call(val) === "[object Map]");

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
    if (hasExtraContainerProperties(val, true) || seen.has(val)) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    seen.add(val);
    const out: unknown[] = [];
    for (const item of val) {
      const sanitized = sanitizeDirectJsonValue(item, seen);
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
      defineCleanProperty(clean, k, sanitized);
    }
    seen.delete(val);
    return clean;
  }
  return INVALID_EXPLAIN_DIRECT_INPUT;
};

const sanitizeDirectBindParams = (val: unknown): unknown => {
  if (isDirtyDirectPrimitive(val)) {
    return INVALID_EXPLAIN_DIRECT_INPUT;
  }
  if (typeof val === "object" && val !== null) {
    if (!Array.isArray(val) && (!isPlainZeroArgObject(val) || !isRecord(val))) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    return sanitizeDirectJsonValue(val, new WeakSet());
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
      defineCleanProperty(clean, k, v);
      continue;
    }
    if (EXPLAIN_DIRECT_PARAM_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      const sanitized = sanitizeDirectBindParams(v);
      if (sanitized === INVALID_EXPLAIN_DIRECT_INPUT) {
        return INVALID_EXPLAIN_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, sanitized);
      continue;
    }
    const sanitizedUnknown = sanitizeDirectJsonValue(v, new WeakSet());
    if (sanitizedUnknown === INVALID_EXPLAIN_DIRECT_INPUT) {
      return INVALID_EXPLAIN_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, sanitizedUnknown);
  }
  return clean;
};

const extractCleanCodeModeMapRecord = (
  mapVal: object & Iterable<unknown>,
): unknown => {
  if (hasExtraContainerProperties(mapVal, false)) {
    return INVALID_EXPLAIN_CODE_MODE_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const entry of mapVal) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const rawKey: unknown = entry[0];
    const val: unknown = entry[1];
    if (
      typeof rawKey === "symbol" ||
      (typeof rawKey === "object" && rawKey !== null)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    const key = String(rawKey);
    if (
      FORBIDDEN_EXPLAIN_OWN_KEYS.has(key) ||
      typeof val === "symbol" ||
      typeof val === "function"
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    defineCleanProperty(clean, key, val);
  }
  return clean;
};

/** Code Mode unwrapper for 1-element string containers (`[str]` or `Set([str])`) and `null` -> `undefined`. */
export const coerceExplainCodeModeString = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return val.length === 1 && typeof val[0] === "string" ? val[0] : val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    const arr = Array.from(val);
    return arr.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
  }
  return val;
};

/** Code Mode parameter-binding coercer (`Set`, `Map`, TypedArrays, JSON strings, `null` -> `undefined`). */
export const coerceExplainCodeModeBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return extractCleanCodeModeMapRecord(val);
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return val;
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array) &&
    isIterableObject(val)
  ) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return Array.from(val);
  }
  if (typeof val === "object") {
    if (
      !isPlainZeroArgObject(val) ||
      !isRecord(val) ||
      hasForbiddenExplainOwnKeys(val)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
        if (isPlainZeroArgObject(parsed) && isRecord(parsed)) {
          if (hasForbiddenExplainOwnKeys(parsed)) {
            return INVALID_EXPLAIN_CODE_MODE_INPUT;
          }
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for parameters
      }
    }
  }
  return val;
};

const isBlankOrQuotedEmptyQuery = (val: unknown): boolean => {
  const unwrapped = coerceExplainCodeModeString(val);
  return (
    typeof unwrapped === "string" &&
    unwrapped
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim() === ""
  );
};

const isEmptyCodeModeParams = (val: unknown): boolean => {
  if (val === undefined || val === null) return true;
  if (typeof val === "string") return val.trim() === "";
  if (Array.isArray(val)) return val.length === 0;
  if (isSetLike(val)) return Array.from(val).length === 0;
  if (isMapLike(val)) return Array.from(val).length === 0;
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>).length === 0;
  }
  if (
    typeof val === "object" &&
    Object.prototype.toString.call(val) === "[object Object]"
  ) {
    return Object.keys(val).length === 0;
  }
  return false;
};

/** Code Mode preprocessor (`undefined`/`null` -> `{}`, `Map` -> plain object, alias/blank/empty fallback). */
export const preprocessExplainCodeModeInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return {};
  }
  let rawObj: Record<string, unknown>;
  if (isMapLike(rawVal)) {
    const mapped = extractCleanCodeModeMapRecord(rawVal);
    if (!isRecord(mapped)) {
      return mapped;
    }
    rawObj = mapped;
  } else {
    if (
      !isPlainZeroArgObject(rawVal) ||
      !isRecord(rawVal) ||
      hasForbiddenExplainOwnKeys(rawVal)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    rawObj = {};
    for (const [k, v] of Object.entries(rawVal)) {
      if (
        FORBIDDEN_EXPLAIN_OWN_KEYS.has(k) ||
        typeof v === "symbol" ||
        typeof v === "function"
      ) {
        return INVALID_EXPLAIN_CODE_MODE_INPUT;
      }
      defineCleanProperty(rawObj, k, v);
    }
  }

  const clean: Record<string, unknown> = {};
  const consumedAliases = new Set<string>([
    ...EXPLAIN_CODE_MODE_QUERY_KEYS,
    ...EXPLAIN_CODE_MODE_PARAM_KEYS,
  ]);
  for (const [k, v] of Object.entries(rawObj)) {
    if (!consumedAliases.has(k)) {
      defineCleanProperty(clean, k, v);
    }
  }

  let chosenQuery: unknown;
  let hasNonBlankQuery = false;
  for (const qk of EXPLAIN_CODE_MODE_QUERY_KEYS) {
    if (!(qk in rawObj)) continue;
    const val = rawObj[qk];
    if (val === undefined || val === null) continue;
    if (!isBlankOrQuotedEmptyQuery(val)) {
      chosenQuery = val;
      hasNonBlankQuery = true;
      break;
    }
    chosenQuery ??= val;
  }
  if (chosenQuery !== undefined || hasNonBlankQuery) {
    defineCleanProperty(clean, "query", chosenQuery);
  }

  let chosenParams: unknown;
  let hasNonEmptyParams = false;
  for (const pk of EXPLAIN_CODE_MODE_PARAM_KEYS) {
    if (!(pk in rawObj)) continue;
    const val = rawObj[pk];
    if (val === undefined || val === null) continue;
    if (!isEmptyCodeModeParams(val)) {
      chosenParams = val;
      hasNonEmptyParams = true;
      break;
    }
    chosenParams ??= val;
  }
  if (chosenParams !== undefined || hasNonEmptyParams) {
    defineCleanProperty(clean, "parameters", chosenParams);
  }

  return clean;
};
