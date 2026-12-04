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
import { isMapLike, isSetLike } from "../schema-container-guards.js";
import {
  FORBIDDEN_EXPLAIN_OWN_KEYS,
  INVALID_EXPLAIN_DIRECT_INPUT,
  defineCleanExplainProperty,
  hasForbiddenExplainOwnKeys,
  preprocessExplainDirectInput,
} from "./explain-direct-preprocess.js";
import {
  hasDirtyCodeModeValue,
  isNumericTypedArray,
} from "./explain-dirty-guards.js";

export { INVALID_EXPLAIN_DIRECT_INPUT, preprocessExplainDirectInput };

/** Sentinel emitted when Code Mode preprocessing rejects non-plain objects or dirty containers. */
export const INVALID_EXPLAIN_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-explain-code-mode-input",
);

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
  if (isSetLike(val)) {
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
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenExplainOwnKeys(val) ||
      hasDirtyCodeModeValue(val, new WeakSet())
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
  if (isSetLike(val)) return Array.from(val).length === 0;
  if (isMapLike(val)) return Array.from(val).length === 0;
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
  if (isMapLike(rawVal)) {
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
