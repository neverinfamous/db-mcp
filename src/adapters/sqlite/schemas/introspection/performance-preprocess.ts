/**
 * Code Mode Input Preprocessors for `sqlite_index_audit` and `sqlite_query_plan`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js` and
 * `performance-direct-preprocess.js`) so `schemas/introspection/performance.ts`
 * avoids circular ESM imports with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { INVALID_PERFORMANCE_DIRECT_INPUT } from "./performance-direct-preprocess.js";

const FORBIDDEN_PERFORMANCE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const hasForbiddenPerformanceOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_PERFORMANCE_OWN_KEYS.has(key),
  );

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

const extractCleanMapRecord = (mapVal: object & Iterable<unknown>): unknown => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenPerformanceOwnKeys(mapVal)
  ) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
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
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    const key = String(rawKey);
    if (
      FORBIDDEN_PERFORMANCE_OWN_KEYS.has(key) ||
      typeof val === "symbol" ||
      typeof val === "function"
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    defineCleanProperty(clean, key, val);
  }
  return clean;
};

/** Code Mode top-level container preprocessor (`undefined` -> `{}`, `Map` -> plain object, dirty-key guard). */
export const preprocessPerformanceCodeModeContainer = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (isMapLike(rawVal)) {
    return extractCleanMapRecord(rawVal);
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenPerformanceOwnKeys(rawVal)
  ) {
    return INVALID_PERFORMANCE_DIRECT_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_PERFORMANCE_OWN_KEYS.has(k) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, v);
  }
  return clean;
};

/** Code Mode parameter-binding coercer (`Set`, `Map`, TypedArrays, JSON strings, `null` -> `undefined`). */
export const coerceCodeModeBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return extractCleanMapRecord(val);
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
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
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return Array.from(val);
  }
  if (typeof val === "object") {
    if (
      !isPlainZeroArgObject(val) ||
      !isRecord(val) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return val;
  }
  if (typeof val !== "string") {
    return val;
  }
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
        return hasForbiddenPerformanceOwnKeys(parsed)
          ? INVALID_PERFORMANCE_DIRECT_INPUT
          : parsed;
      }
    } catch {
      // Leave as original string so Zod rejects invalid JSON string for parameters
    }
  }
  return val;
};

/** Code Mode unwrapper for 1-element string containers (`[str]` or `Set([str])`) and `null` -> `undefined`. */
export const coerceCodeModeSingleString = (val: unknown): unknown => {
  if (val === null) return undefined;
  let arr: unknown[] | undefined;
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    arr = val;
  } else if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    arr = Array.from(val);
  }
  return arr?.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
};

/** Code Mode enum lowercaser/quote-stripper (`null` -> `undefined`). */
export const coerceCodeModeLowerEnum = (val: unknown): unknown => {
  if (val === null) return undefined;
  return typeof val === "string"
    ? val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase()
    : val;
};

const isBlankOrQuotedEmptySql = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";

const coerceCodeModeQueryItem = (item: unknown): unknown => {
  if (typeof item === "string") {
    const trimmed = item.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          isRecord(parsed) &&
          ("sql" in parsed || "query" in parsed || "statement" in parsed)
        ) {
          return coerceCodeModeQueryItem(parsed);
        }
      } catch {
        /* Fall through */
      }
    }
    return item;
  }
  if (typeof item === "object" && item !== null && !Array.isArray(item)) {
    let obj: Record<string, unknown>;
    if (isMapLike(item)) {
      const mapped = extractCleanMapRecord(item);
      if (!isRecord(mapped)) return mapped;
      obj = mapped;
    } else if (isRecord(item)) {
      if (!isPlainZeroArgObject(item) || hasForbiddenPerformanceOwnKeys(item)) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      obj = {};
      for (const [k, v] of Object.entries(item)) {
        if (
          FORBIDDEN_PERFORMANCE_OWN_KEYS.has(k) ||
          typeof v === "symbol" ||
          typeof v === "function"
        ) {
          return INVALID_PERFORMANCE_DIRECT_INPUT;
        }
        defineCleanProperty(obj, k, v);
      }
    } else {
      return item;
    }
    const sqlEmpty = isBlankOrQuotedEmptySql(obj["sql"]);
    if (obj["sql"] === undefined || obj["sql"] === null || sqlEmpty) {
      if (
        typeof obj["query"] === "string" &&
        (!sqlEmpty || !isBlankOrQuotedEmptySql(obj["query"]))
      ) {
        obj["sql"] = obj["query"];
      } else if (
        typeof obj["statement"] === "string" &&
        (!sqlEmpty || !isBlankOrQuotedEmptySql(obj["statement"]))
      ) {
        obj["sql"] = obj["statement"];
      }
    }
    Reflect.deleteProperty(obj, "query");
    Reflect.deleteProperty(obj, "statement");
    if (obj["parameters"] === undefined || obj["parameters"] === null) {
      const altParams =
        obj["params"] ??
        obj["queryParams"] ??
        obj["query_params"] ??
        obj["values"] ??
        obj["args"];
      if (altParams !== undefined && altParams !== null) {
        obj["parameters"] = altParams;
      } else {
        Reflect.deleteProperty(obj, "parameters");
      }
    }
    for (const k of ["params", "queryParams", "query_params", "values", "args"]) {
      Reflect.deleteProperty(obj, k);
    }
    return obj;
  }
  return item;
};

const tryUnwrapJsonQueryArray = (
  item: string,
): unknown[] | typeof INVALID_PERFORMANCE_DIRECT_INPUT | undefined => {
  const trimmed = item.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return unwrapCodeModeQueryItems(parsed);
    }
  } catch {
    /* Fall through */
  }
  return undefined;
};

const unwrapCodeModeQueryItems = (
  items: readonly unknown[],
): unknown[] | typeof INVALID_PERFORMANCE_DIRECT_INPUT => {
  const out: unknown[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const nested = tryUnwrapJsonQueryArray(item);
      if (nested !== undefined) {
        if (nested === INVALID_PERFORMANCE_DIRECT_INPUT) {
          return INVALID_PERFORMANCE_DIRECT_INPUT;
        }
        out.push(...nested);
        continue;
      }
    } else if (Array.isArray(item)) {
      if (
        hasExtraContainerProperties(item, true) ||
        hasForbiddenPerformanceOwnKeys(item)
      ) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      const nested = unwrapCodeModeQueryItems(item);
      if (nested === INVALID_PERFORMANCE_DIRECT_INPUT) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      out.push(...nested);
      continue;
    } else if (isSetLike(item)) {
      if (
        hasExtraContainerProperties(item, false) ||
        hasForbiddenPerformanceOwnKeys(item)
      ) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      const nested = unwrapCodeModeQueryItems(Array.from(item));
      if (nested === INVALID_PERFORMANCE_DIRECT_INPUT) {
        return INVALID_PERFORMANCE_DIRECT_INPUT;
      }
      out.push(...nested);
      continue;
    }
    const coercedItem = coerceCodeModeQueryItem(item);
    if (coercedItem === INVALID_PERFORMANCE_DIRECT_INPUT) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    out.push(coercedItem);
  }
  return out;
};

/** Code Mode `queriesToAnalyze` normalizer (strings, JSON arrays, Sets, Maps, alias keys). */
export const coerceCodeModeQueriesToAnalyze = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") return unwrapCodeModeQueryItems([val]);
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return unwrapCodeModeQueryItems(Array.from(val));
  }
  if (typeof val === "object" && !Array.isArray(val)) {
    const coerced = coerceCodeModeQueryItem(val);
    return coerced === INVALID_PERFORMANCE_DIRECT_INPUT
      ? INVALID_PERFORMANCE_DIRECT_INPUT
      : [coerced];
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenPerformanceOwnKeys(val)
    ) {
      return INVALID_PERFORMANCE_DIRECT_INPUT;
    }
    return unwrapCodeModeQueryItems(val);
  }
  return val;
};
