import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { hasDeepDirtyStatsValue } from "./basic-count-direct-preprocess.js";
import { isMapValue, isSetValue } from "./basic-count-codemode-preprocess.js";

const PERCENTILE_ARRAY_KEYS = new Set([
  "percentiles",
  "percentile",
  "p",
  "pct",
  "pcts",
  "pts",
  "q",
  "quantile",
  "quantiles",
]);

const isInvalidMapKey = (key: unknown): boolean =>
  typeof key === "symbol" ||
  typeof key === "function" ||
  (typeof key === "object" && key !== null) ||
  FORBIDDEN_CORE_OWN_KEYS.has(String(key));

const isIterableObject = (v: object): v is Iterable<unknown> =>
  Symbol.iterator in v && typeof v[Symbol.iterator] === "function";

export const isNumericTypedArray = (
  val: unknown,
): val is object & Iterable<unknown> => {
  if (typeof val !== "object" || val === null) return false;
  const tag = Object.prototype.toString.call(val);
  if (
    (ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      tag !== "[object DataView]") ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  ) {
    return isIterableObject(val);
  }
  return false;
};

function hasDeepDirtyPercentileArrayOrSet(
  val: readonly unknown[] | (object & Iterable<unknown>),
  allowTypedArrayAtLeaf: boolean,
  seen: WeakSet<object>,
  isRootTuple: boolean,
): boolean {
  const isArr = Array.isArray(val);
  if (hasExtraContainerProperties(val, isArr)) return true;
  seen.add(val);
  try {
    if (isArr) {
      for (let i = 0; i < val.length; i++) {
        if (!Object.hasOwn(val, String(i))) return true;
      }
    }
    const arr: readonly unknown[] = isArr ? val : Array.from(val);
    if (
      allowTypedArrayAtLeaf &&
      arr.length === 1 &&
      isNumericTypedArray(arr[0]) &&
      !hasExtraContainerProperties(arr[0], true)
    ) {
      return false;
    }
    if (arr.length === 1 && !allowTypedArrayAtLeaf && isRootTuple) {
      return hasDeepDirtyPercentileValue(arr[0], false, seen, true);
    }
    if (arr.length >= 2 && isRootTuple) {
      for (let i = 0; i < arr.length; i++) {
        if (hasDeepDirtyPercentileValue(arr[i], i >= 1, seen, false)) {
          return true;
        }
      }
      return false;
    }
    for (const item of arr) {
      if (hasDeepDirtyStatsValue(item, true, seen)) return true;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDeepDirtyPercentileMap(
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  try {
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) return true;
      const [k, v] = entry;
      if (isInvalidMapKey(k)) return true;
      const allowTyped =
        typeof k === "string" && PERCENTILE_ARRAY_KEYS.has(k);
      if (hasDeepDirtyPercentileValue(v, allowTyped, seen, k === "table")) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDeepDirtyPercentileRecord(
  val: Record<string, unknown>,
  seen: WeakSet<object>,
): boolean {
  seen.add(val);
  try {
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (FORBIDDEN_CORE_OWN_KEYS.has(k)) return true;
      const allowTyped = PERCENTILE_ARRAY_KEYS.has(k);
      if (hasDeepDirtyPercentileValue(val[k], allowTyped, seen, k === "table")) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

/**
 * Dirty-value guard for `sqlite_stats_percentile` Code Mode inputs:
 * rejects Symbols, functions, own `__proto__`/`constructor`/`prototype`,
 * cycles (`WeakSet`), sparse arrays, dirty containers, non-plain objects,
 * and `TypedArray`s anywhere EXCEPT inside `percentiles` alias fields or
 * positional percentile slots (`index >= 1` in multi-element root tuples).
 */
export function hasDeepDirtyPercentileValue(
  val: unknown,
  allowTypedArrayAtLeaf = false,
  seen = new WeakSet(),
  isRootTuple = true,
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (isNumericTypedArray(val)) {
    return !(allowTypedArrayAtLeaf && !hasExtraContainerProperties(val, true));
  }
  if (Array.isArray(val) || isSetValue(val)) {
    return hasDeepDirtyPercentileArrayOrSet(
      val,
      allowTypedArrayAtLeaf,
      seen,
      isRootTuple,
    );
  }
  if (isMapValue(val)) {
    return hasDeepDirtyPercentileMap(val, seen);
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return hasDeepDirtyPercentileRecord(val, seen);
  }
  return true;
}

const INVALID_SYMBOL_PLACEHOLDER: Readonly<Record<string, never>> =
  Object.freeze({});

/** Replace raw `Symbol` values with a frozen placeholder so Zod never leaks `"received symbol"`. */
export const shieldSymbol = (v: unknown): unknown =>
  typeof v === "symbol" ? INVALID_SYMBOL_PLACEHOLDER : v;

/** Replace raw `Symbol` values (top-level or array elements) without altering valid inputs. */
export const shieldArraySymbols = (v: unknown): unknown => {
  if (typeof v === "symbol") {
    return INVALID_SYMBOL_PLACEHOLDER;
  }
  if (!Array.isArray(v)) {
    return v;
  }
  return v.some((item) => typeof item === "symbol")
    ? v.map(shieldSymbol)
    : v;
};

const sanitizeConditionItemSymbols = (item: unknown): unknown => {
  if (typeof item === "symbol") {
    return INVALID_SYMBOL_PLACEHOLDER;
  }
  if (!isRecord(item)) {
    return item;
  }
  const col = item["column"];
  const isExpr = item["isExpression"];
  if (typeof col !== "symbol" && typeof isExpr !== "symbol") {
    return item;
  }
  return {
    ...item,
    ...(typeof col === "symbol" ? { column: INVALID_SYMBOL_PLACEHOLDER } : {}),
    ...(typeof isExpr === "symbol"
      ? { isExpression: INVALID_SYMBOL_PLACEHOLDER }
      : {}),
  };
};

/** Normalize Code Mode `conditions` while shielding raw `Symbol` values at top level and item fields. */
export const shieldNormalizedConditions = (
  v: unknown,
  normalizeFn: (raw: unknown) => unknown,
): unknown => {
  if (typeof v === "symbol") {
    return false;
  }
  const normalized = normalizeFn(v);
  if (typeof normalized === "symbol") {
    return false;
  }
  return Array.isArray(normalized)
    ? normalized.map(sanitizeConditionItemSymbols)
    : normalized;
};
