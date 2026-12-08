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
import {
  isMapInstance,
  isRegExpValue,
  isSetInstance,
} from "./regex-codemode-helpers.js";

const VALIDATE_REGEX_SLOT_KEYS = new Set([
  "pattern", "type", "validationType", "validation_type", "format", "mode", "rule", "validator",
  "customPattern", "custom_pattern", "regex", "regexp", "customRegex", "custom_regex", "expr", "expression",
]);

function hasDisallowedArrayOrSetValue(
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
          hasDisallowedObjectValue(
            val[i],
            allowRegExp ||
              (allowTupleTailRegExp && i >= 1 && isRegExpValue(val[i])),
            false,
            seen,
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
        hasDisallowedObjectValue(
          item,
          allowRegExp ||
            (allowTupleTailRegExp && idx >= 1 && isRegExpValue(item)),
          false,
          seen,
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

function hasDisallowedMapOrRecordValue(
  val: Map<unknown, unknown> | Record<string, unknown>,
  allowRegExp: boolean,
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
          hasDisallowedObjectValue(
            v,
            allowRegExp && VALIDATE_REGEX_SLOT_KEYS.has(String(k)),
            false,
            seen,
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
    for (const key in val) {
      if (!Object.hasOwn(val, key)) continue;
      if (
        hasDisallowedObjectValue(
          val[key],
          allowRegExp && VALIDATE_REGEX_SLOT_KEYS.has(key),
          false,
          seen,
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

export function hasDisallowedObjectValue(
  val: unknown,
  allowRegExp = false,
  allowTupleTailRegExp = false,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) return true;
  if (isRegExpValue(val)) return !allowRegExp;
  if (isNonPlainObject(val)) return true;
  if (Array.isArray(val) || isSetInstance(val)) {
    return hasDisallowedArrayOrSetValue(
      val,
      allowRegExp,
      allowTupleTailRegExp,
      seen,
    );
  }
  if (isMapInstance(val) || (isPlainZeroArgObject(val) && isRecord(val))) {
    return hasDisallowedMapOrRecordValue(val, allowRegExp, seen);
  }
  return true;
}
