/**
 * Code Mode Input Preprocessors for `sqlite_explain_query` and `sqlite_query_cost`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js` and
 * `explain-direct-preprocess.js`) so `schemas/performance/queries-and-indexes.ts`
 * avoids circular ESM imports with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_EXPLAIN_OWN_KEYS,
  INVALID_EXPLAIN_DIRECT_INPUT,
  defineCleanExplainProperty,
  hasForbiddenExplainOwnKeys,
  preprocessExplainDirectInput,
} from "./explain-direct-preprocess.js";

export { INVALID_EXPLAIN_DIRECT_INPUT, preprocessExplainDirectInput };

/** Sentinel emitted when Code Mode preprocessing rejects non-plain objects or dirty containers. */
export const INVALID_EXPLAIN_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-explain-code-mode-input",
);

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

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

const isIterableObject = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" && val !== null && Symbol.iterator in val;

const isSetInstance = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Set) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    Set.prototype.values.call(val);
    return true;
  } catch {
    return false;
  }
};

const isMapInstance = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Map) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    Map.prototype.entries.call(val);
    return true;
  } catch {
    return false;
  }
};

const getValidDateTimestamp = (val: unknown): number | undefined => {
  if (typeof val !== "object" || val === null) return undefined;
  try {
    return Date.prototype.getTime.call(val);
  } catch {
    return undefined;
  }
};

const isArrayBufferInstance = (val: unknown): boolean => {
  if (val instanceof ArrayBuffer) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(
      ArrayBuffer.prototype,
      "byteLength",
    );
    return typeof desc?.get === "function" && typeof desc.get.call(val) === "number";
  } catch {
    return false;
  }
};

const isUint8ArrayLike = (val: unknown): boolean =>
  val instanceof Uint8Array ||
  (ArrayBuffer.isView(val) &&
    Object.prototype.toString.call(val) === "[object Uint8Array]");

const isDataViewLike = (val: unknown): boolean =>
  val instanceof DataView ||
  (ArrayBuffer.isView(val) &&
    Object.prototype.toString.call(val) === "[object DataView]");

const isNumericTypedArray = (
  val: unknown,
): val is ArrayBufferView & Iterable<unknown> =>
  ArrayBuffer.isView(val) &&
  !isDataViewLike(val) &&
  !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
  !isUint8ArrayLike(val) &&
  isIterableObject(val);

const hasDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean"
  ) {
    return false;
  }
  if (typeof val === "number") {
    return !Number.isFinite(val);
  }
  if (typeof val === "bigint") {
    return val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return true;
  }
  if (seen.has(val) || hasForbiddenExplainOwnKeys(val)) {
    return true;
  }

  const dateTs = getValidDateTimestamp(val);
  if (dateTs !== undefined) {
    return Number.isNaN(dateTs) || hasExtraContainerProperties(val, false);
  }
  if (isArrayBufferInstance(val) || isDataViewLike(val)) {
    return hasExtraContainerProperties(val, false);
  }
  if (ArrayBuffer.isView(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    if (isNumericTypedArray(val)) {
      for (const item of val) {
        if (hasDirtyCodeModeValue(item, seen)) {
          return true;
        }
      }
    }
    return false;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (!Object.hasOwn(val, String(i)) || hasDirtyCodeModeValue(val[i], seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDirtyCodeModeValue(item, seen)) {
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
      if (!Array.isArray(entry) || entry.length < 2) {
        seen.delete(val);
        return true;
      }
      const rawKey: unknown = entry[0];
      const entryVal: unknown = entry[1];
      if (
        typeof rawKey !== "string" ||
        FORBIDDEN_EXPLAIN_OWN_KEYS.has(rawKey) ||
        hasDirtyCodeModeValue(entryVal, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const [k, v] of Object.entries(val)) {
    if (
      FORBIDDEN_EXPLAIN_OWN_KEYS.has(k) ||
      hasDirtyCodeModeValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const extractCleanCodeModeMapRecord = (
  mapVal: object & Iterable<unknown>,
): unknown => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenExplainOwnKeys(mapVal)
  ) {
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
      typeof rawKey !== "string" ||
      FORBIDDEN_EXPLAIN_OWN_KEYS.has(rawKey) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    defineCleanExplainProperty(clean, rawKey, val);
  }
  return clean;
};

/** Code Mode unwrapper for 1-element string containers (`[str]` or `Set([str])`) and `null` -> `undefined`. */
export const coerceExplainCodeModeString = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return val.length === 1 && typeof val[0] === "string" ? val[0] : val;
  }
  if (isSetInstance(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    const arr = Array.from(val);
    return arr.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return INVALID_EXPLAIN_CODE_MODE_INPUT;
  }
  return val;
};

/** Code Mode parameter-binding coercer (`Set`, `Map`, TypedArrays, JSON strings, `null` -> `undefined`). */
export const coerceExplainCodeModeBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol" || typeof val === "function") {
    return INVALID_EXPLAIN_CODE_MODE_INPUT;
  }
  if (isSetInstance(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return Array.from(val);
  }
  if (isMapInstance(val)) {
    return extractCleanCodeModeMapRecord(val);
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return val;
  }
  if (isNumericTypedArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    return Array.from(val);
  }
  if (typeof val === "object") {
    if (
      !isPlainZeroArgObject(val) ||
      !isRecord(val) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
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
          return hasDirtyCodeModeValue(parsed, new WeakSet())
            ? INVALID_EXPLAIN_CODE_MODE_INPUT
            : parsed;
        }
        if (isPlainZeroArgObject(parsed) && isRecord(parsed)) {
          return hasDirtyCodeModeValue(parsed, new WeakSet())
            ? INVALID_EXPLAIN_CODE_MODE_INPUT
            : parsed;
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
  if (isSetInstance(val)) return Array.from(val).length === 0;
  if (isMapInstance(val)) return Array.from(val).length === 0;
  if (isNumericTypedArray(val)) {
    return Array.from(val).length === 0;
  }
  if (
    isPlainZeroArgObject(val) &&
    isRecord(val) &&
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
  if (typeof rawVal !== "object") {
    return INVALID_EXPLAIN_CODE_MODE_INPUT;
  }
  const seen = new WeakSet();
  let rawObj: Record<string, unknown>;
  if (isMapInstance(rawVal)) {
    if (hasDirtyCodeModeValue(rawVal, seen)) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    const mapped = extractCleanCodeModeMapRecord(rawVal);
    if (!isRecord(mapped)) {
      return mapped;
    }
    rawObj = mapped;
  } else {
    if (
      !isPlainZeroArgObject(rawVal) ||
      !isRecord(rawVal) ||
      hasForbiddenExplainOwnKeys(rawVal) ||
      hasDirtyCodeModeValue(rawVal, seen)
    ) {
      return INVALID_EXPLAIN_CODE_MODE_INPUT;
    }
    rawObj = {};
    for (const [k, v] of Object.entries(rawVal)) {
      if (FORBIDDEN_EXPLAIN_OWN_KEYS.has(k)) {
        return INVALID_EXPLAIN_CODE_MODE_INPUT;
      }
      defineCleanExplainProperty(rawObj, k, v);
    }
  }

  const clean: Record<string, unknown> = {};
  const consumedAliases = new Set<string>([
    ...EXPLAIN_CODE_MODE_QUERY_KEYS,
    ...EXPLAIN_CODE_MODE_PARAM_KEYS,
  ]);
  for (const [k, v] of Object.entries(rawObj)) {
    if (!consumedAliases.has(k)) {
      defineCleanExplainProperty(clean, k, v);
    }
  }

  let chosenQuery: unknown;
  let hasNonBlankQuery = false;
  for (const qk of EXPLAIN_CODE_MODE_QUERY_KEYS) {
    if (!Object.hasOwn(rawObj, qk)) continue;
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
    defineCleanExplainProperty(clean, "query", chosenQuery);
  }

  let chosenParams: unknown;
  let hasNonEmptyParams = false;
  for (const pk of EXPLAIN_CODE_MODE_PARAM_KEYS) {
    if (!Object.hasOwn(rawObj, pk)) continue;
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
    defineCleanExplainProperty(clean, "parameters", chosenParams);
  }

  return clean;
};
