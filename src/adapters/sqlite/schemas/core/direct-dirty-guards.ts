/**
 * Direct MCP Dirty-Input Guards & Registration Preprocessors for Core Convenience Tools
 *
 * Cycle-free pure helpers (no imports from `tools/` or `codemode/`).
 * Rejects non-plain objects, dirty containers (`Set`/`Map`/extra-property arrays),
 * Symbols, and own `__proto__` keys before Zod validation.
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";

const CONDITION_SLOT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

/** Return `true` if `val` is a `Set` (including cross-realm `Set` instances). */
export const isSetLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

/** Return `true` if `val` is a `Map` (including cross-realm `Map` instances). */
export const isMapLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const hasOwnProto = (val: object): boolean =>
  Object.hasOwn(val, "__proto__") ||
  Object.getOwnPropertyNames(val).includes("__proto__");

const isBindableSpecialObject = (val: object): boolean =>
  val instanceof Date ||
  Object.prototype.toString.call(val) === "[object Date]" ||
  ArrayBuffer.isView(val) ||
  isArrayBuffer(val);

const hasDirtyConditionBindValue = (
  val: unknown,
  seen: WeakSet<object>,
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
  if (isSetLike(val) || isMapLike(val)) {
    return true;
  }
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (isBindableSpecialObject(val)) {
    return false;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDirtyConditionBindValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) => k === "__proto__" || hasDirtyConditionBindValue(child, seen),
  );
  seen.delete(val);
  return dirty;
};

const hasDirtyConditionPayload = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined || typeof val === "string") {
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
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasOwnProto(val)
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => {
      if (
        typeof item !== "object" ||
        item === null ||
        Array.isArray(item) ||
        isSetLike(item) ||
        isMapLike(item) ||
        !isPlainZeroArgObject(item) ||
        !isRecord(item) ||
        Object.getOwnPropertySymbols(item).length > 0 ||
        hasOwnProto(item)
      ) {
        return true;
      }
      return Object.entries(item).some(
        ([k, child]) =>
          k === "__proto__" || hasDirtyConditionBindValue(child, seen),
      );
    });
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) =>
      k === "__proto__" || hasDirtyConditionBindValue(child, seen),
  );
  seen.delete(val);
  return dirty;
};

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
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasOwnProto(val)
  ) {
    return true;
  }
  if (seen.has(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) => k === "__proto__" || hasDirtyConditionBindValue(child, seen),
  );
  seen.delete(val);
  return dirty;
};

/** Return `true` when any nested value contains disallowed non-plain objects, containers, Symbols, or `__proto__`. */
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
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasOwnProto(val)
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDeepDirtyDirectValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(([k, child]) => {
    if (k === "__proto__") {
      return true;
    }
    if (CONDITION_SLOT_KEYS.has(k)) {
      return hasDirtyConditionPayload(child, seen);
    }
    if (bindRecordSlotKeys?.has(k) === true) {
      return hasDirtyBindRecordPayload(child, seen);
    }
    return hasDeepDirtyDirectValue(child, seen);
  });
  seen.delete(val);
  return dirty;
};

/** Return `true` when `val` is a plain array with no extra properties or Symbols. */
export const isCleanDirectArray = (val: unknown): val is unknown[] =>
  Array.isArray(val) &&
  !hasExtraContainerProperties(val, true) &&
  Object.getOwnPropertySymbols(val).length === 0;

/** Direct registration preprocessor converting JSON `null` to `undefined` for optional scalar slots. */
export const directNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

/** Direct registration preprocessor for numbers (`null` -> `undefined`, `-0` -> `0`, rejects strings/BigInts). */
export const coerceDirectOptionalNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return INVALID_CORE_CONVENIENCE_INPUT;
};

/** Direct registration preprocessor for string arrays (`null` -> `undefined`, rejects strings/Sets/dirty arrays). */
export const coerceDirectOptionalStringArray = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isCleanDirectArray(val)) {
    return val;
  }
  return INVALID_CORE_CONVENIENCE_INPUT;
};

/** Direct registration preprocessor for `conditions` rejecting Sets, Maps, dirty objects, and non-plain payloads. */
export const coerceDirectOptionalRegistrationConditions = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDirtyConditionPayload(val, new WeakSet())) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  return normalizeConditions(val);
};
