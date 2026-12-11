/**
 * Direct MCP Dirty-Input Guards & Registration Preprocessors for Core Convenience Tools
 *
 * Cycle-free pure helpers (no imports from `tools/` or `codemode/`).
 * Rejects non-plain objects, dirty containers (`Set`/`Map`/extra-property arrays),
 * Symbols, and own `__proto__`/`constructor`/`prototype` keys before Zod validation.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "./queries-direct-preprocess.js";
import {
  hasDirtyConditionBindValue,
  hasDirtyConditionPayload,
  isMapLike,
  isSetLike,
} from "./condition-dirty-guards.js";

export { isMapLike, isSetLike };

const CONDITION_SLOT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

const hasDirtyBindRecordPayload = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (
    typeof val !== "object" ||
    Array.isArray(val) ||
    isSetLike(val) ||
    isMapLike(val) ||
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenCoreOwnKeys(val)
  ) {
    return true;
  }
  if (seen.has(val)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      hasDirtyConditionBindValue(val[k], seen, true, false, false)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

/** Return `true` when any nested value contains disallowed non-plain objects, containers, Symbols, or forbidden own keys. */
export const hasDeepDirtyDirectValue = (
  val: unknown,
  seen = new WeakSet(),
  bindRecordSlotKeys?: ReadonlySet<string>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (
    isSetLike(val) ||
    isMapLike(val) ||
    hasForbiddenCoreOwnKeys(val)
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    let dirty = false;
    for (let i = 0; i < val.length; i++) {
      if (!(i in val) || hasDeepDirtyDirectValue(val[i], seen)) {
        dirty = true;
        break;
      }
    }
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      dirty = true;
      break;
    }
    const child = val[k];
    const isDirty = CONDITION_SLOT_KEYS.has(k)
      ? hasDirtyConditionPayload(child, seen, false)
      : bindRecordSlotKeys?.has(k) === true
        ? hasDirtyBindRecordPayload(child, seen)
        : hasDeepDirtyDirectValue(child, seen);
    if (isDirty) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

/** Return `true` when `val` is a dense plain array with no extra properties, Symbols, or forbidden own keys. */
export const isCleanDirectArray = (val: unknown): val is unknown[] => {
  if (
    !Array.isArray(val) ||
    hasExtraContainerProperties(val, true) ||
    hasForbiddenCoreOwnKeys(val)
  ) {
    return false;
  }
  for (let i = 0; i < val.length; i++) {
    if (!(i in val)) {
      return false;
    }
  }
  return true;
};

/** Direct registration preprocessor converting JSON `null` to `undefined` and shielding Symbols from Zod type errors. */
export const directNullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Direct registration preprocessor for numbers (`null` -> `undefined`, `-0` -> `0`, shields Symbols). */
export const coerceDirectOptionalNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/** Direct registration preprocessor for string arrays (`null` -> `undefined`, shields Symbols and blocks dirty/sparse arrays). */
export const coerceDirectOptionalStringArray = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  if (!Array.isArray(val)) {
    return val;
  }
  if (
    isCleanDirectArray(val) &&
    !val.some((item) => typeof item === "symbol")
  ) {
    return val;
  }
  return Object.freeze({});
};

/** Direct registration preprocessor for `conditions` rejecting Sets, Maps, dirty objects, and non-plain payloads without sentinel leaks. */
export const coerceDirectOptionalRegistrationConditions = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDirtyConditionPayload(val, new WeakSet())) {
    return typeof val === "string" ||
      typeof val === "symbol" ||
      typeof val === "function" ||
      Array.isArray(val) ||
      isRecord(val)
      ? false
      : val;
  }
  return normalizeConditions(val);
};
