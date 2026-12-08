import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";

const PATTERN_REGEXP_KEYS = new Set([
  "pattern",
  "regex",
  "regexp",
  "expr",
  "expression",
]);

export const isSetInstance = (val: unknown): val is Set<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

export const isMapInstance = (val: unknown): val is Map<unknown, unknown> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

export const isRegExpValue = (val: unknown): val is RegExp =>
  val instanceof RegExp ||
  Object.prototype.toString.call(val) === "[object RegExp]" ||
  (typeof val === "object" &&
    val !== null &&
    "source" in val &&
    typeof val.source === "string" &&
    "flags" in val &&
    typeof val.flags === "string");

export { copySafeOwnRegexProps, unquoteIdentifier };

function hasDirtyCodeModeArrayOrSet(
  val: readonly unknown[] | Set<unknown>,
  allowRegExp: boolean,
  allowTupleTailRegExp: boolean,
  seen: WeakSet<object>,
): boolean {
  const isArr = Array.isArray(val);
  if (hasExtraContainerProperties(val, isArr)) return true;
  seen.add(val);
  try {
    if (isArr) {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasDirtyCodeModeValue(
            val[i],
            allowRegExp ||
              (allowTupleTailRegExp && i >= 1 && isRegExpValue(val[i])),
            seen,
            false,
          )
        ) {
          return true;
        }
      }
      return false;
    }
    let idx = 0;
    for (const item of val) {
      if (
        hasDirtyCodeModeValue(
          item,
          allowRegExp ||
            (allowTupleTailRegExp && idx >= 1 && isRegExpValue(item)),
          seen,
          false,
        )
      ) {
        return true;
      }
      idx++;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDirtyCodeModeMapOrRecord(
  val: Map<unknown, unknown> | Record<string, unknown>,
  seen: WeakSet<object>,
): boolean {
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const [k, v] of val.entries()) {
        if (
          typeof k === "symbol" ||
          typeof k === "function" ||
          (typeof k === "object" && k !== null) ||
          FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
          hasDirtyCodeModeValue(
            v,
            PATTERN_REGEXP_KEYS.has(String(k)),
            seen,
            false,
          )
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  seen.add(val);
  try {
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (hasDirtyCodeModeValue(val[k], PATTERN_REGEXP_KEYS.has(k), seen, false)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

export function hasDirtyCodeModeValue(
  val: unknown,
  allowRegExp = false,
  seen = new WeakSet(),
  allowTupleTailRegExp = false,
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) return true;
  if (allowRegExp && isRegExpValue(val)) return false;
  if (isNonPlainObject(val)) return true;
  if (Array.isArray(val) || isSetInstance(val)) {
    return hasDirtyCodeModeArrayOrSet(
      val,
      allowRegExp,
      allowTupleTailRegExp,
      seen,
    );
  }
  if (isMapInstance(val) || (isPlainZeroArgObject(val) && isRecord(val))) {
    return hasDirtyCodeModeMapOrRecord(val, seen);
  }
  return true;
}
