import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";
import {
  FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS,
  INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT,
  defineCleanIndexHitRateProp as defineCleanProp,
  unwrapIndexHitRateCodeModeInternal,
} from "./index-hit-rate-unwrap.js";

export { INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT };

export const INVALID_INDEX_HIT_RATE_INPUT = Symbol.for(
  "db-mcp.invalid-index-hit-rate-input",
);

const DOCUMENTED_INDEX_HIT_RATE_DIRECT_KEYS = new Set<string>([
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemIndexes",
  "excludeSystem",
  "includeSystemIndexes",
  "includeSystem",
]);

const hasForbiddenIndexHitRateOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(key),
  );

const hasDeepDirtyDirectValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      typeof val === "bigint" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenIndexHitRateOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyDirectValue(val[i], seen)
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
      FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
      hasDeepDirtyDirectValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDeepDirtyCodeModeSet = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  for (const item of val) {
    if (hasDeepDirtyCodeModeValue(item, seen)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDeepDirtyCodeModeMap = (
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
      FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
      hasDeepDirtyCodeModeValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDeepDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenIndexHitRateOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyCodeModeValue(val[i], seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isSetLike(val)) return hasDeepDirtyCodeModeSet(val, seen);
  if (isMapLike(val)) return hasDeepDirtyCodeModeMap(val, seen);
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const [k, v] of Object.entries(val)) {
    if (
      FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
      hasDeepDirtyCodeModeValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

/**
 * Direct MCP preprocessor for `sqlite_index_hit_rate`:
 * Accepts `undefined` (as `{}`) or clean plain objects with no Symbol/`__proto__`/
 * `constructor`/`prototype`/cycle/BigInt/non-finite/non-plain values, leaving all
 * properties literal for strict `IndexHitRateDirectPostPreprocessSchema` validation.
 */
export const preprocessIndexHitRateDirectParams = (val: unknown): unknown => {
  if (val === undefined) return {};
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenIndexHitRateOwnKeys(val) ||
    hasDeepDirtyDirectValue(val, new WeakSet())
  ) {
    return INVALID_INDEX_HIT_RATE_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k)) {
      return INVALID_INDEX_HIT_RATE_INPUT;
    }
    if (DOCUMENTED_INDEX_HIT_RATE_DIRECT_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v === "object") {
        return INVALID_INDEX_HIT_RATE_INPUT;
      }
    }
    defineCleanProp(clean, k, v);
  }
  return clean;
};

/**
 * Code Mode preprocessor for `sqlite_index_hit_rate`:
 * Rejects cycles, non-plain objects, Symbols, dirty containers, and own
 * `__proto__`/`constructor`/`prototype` keys while unwrapping positional arrays,
 * `Set`/`Map` containers, `[schema, table]` tuples, and `snake_case` aliases.
 */
export const unwrapIndexHitRateInput = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return {};
  }
  if (hasDeepDirtyCodeModeValue(val, new WeakSet())) {
    return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
  }
  return unwrapIndexHitRateCodeModeInternal(val);
};
