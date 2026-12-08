/**
 * Container-Safe Coercion & Dirty-Payload Guards for
 * `sqlite_json_validate_path` and `sqlite_json_merge`.
 *
 * [BOUNDARY] Cycle-free helper module (zero imports from `tools/`,
 * `codemode/`, `validate-merge-preprocess.ts`, or `validate-merge.ts`).
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  coerceRowRecord,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { hasSparseArrayDeep } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

export const isMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/**
 * Move aliases into `canonical`, preserving `null`-free canonical precedence.
 * Always deletes every consumed alias key so `.strict()` schemas never see stray keys.
 */
export const moveAliasesIntoCanonical = (
  target: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  for (const alias of aliases) {
    if (!Object.hasOwn(target, alias)) {
      continue;
    }
    const aliasVal = target[alias];
    Reflect.deleteProperty(target, alias);
    const current = target[canonical];
    if (
      (current === undefined || current === null) &&
      aliasVal !== undefined &&
      aliasVal !== null
    ) {
      target[canonical] = aliasVal;
    }
  }
};

/**
 * Unwrap clean single-element string Array/Set values and reject dirty containers.
 * Multi-element or non-string containers are returned as arrays for standard Zod errors.
 */
export const unwrapSingleStringContainer = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (val.length === 1 && typeof val[0] === "string") {
      return val[0];
    }
    return val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    const items = Array.from(val);
    if (items.length === 1 && typeof items[0] === "string") {
      return items[0];
    }
    return items;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return val;
};

/** Registration preprocessor for `mergeData`: accepts plain objects, Maps, or JSON object strings (`null` -> `undefined`). */
export const coerceJsonMergeDataRegistration = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  const coerced = coerceRowRecord(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Validation preprocessor for `mergeData`: rejects `undefined`, `null`, arrays, dirty containers, and `__proto__` keys. */
export const coerceJsonMergeDataValidation = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return val;
  }
  const coerced = coerceRowRecord(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Coerce optional `deep` flag inputs (`boolean`, `0`/`1` numbers/BigInts, `"true"`/`"false"`/`"1"`/`"0"`, blank/`null` -> `undefined`). */
export const coerceOptionalJsonMergeBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return val;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    return val;
  }
  return val;
};

export const sanitizeFilterField = (val: unknown): unknown => {
  if (
    val === undefined ||
    val === null ||
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "boolean" ||
    typeof val === "bigint"
  ) {
    return val;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    let needsClone = false;
    for (const item of val) {
      if (isMapLike(item)) {
        needsClone = true;
        break;
      }
      if (typeof item === "object" && item !== null) {
        if (
          !isPlainZeroArgObject(item) ||
          hasForbiddenCoreOwnKeys(item)
        ) {
          return INVALID_JSON_CORE_INPUT;
        }
      }
    }
    if (!needsClone) {
      // [INVARIANT] Returning clean arrays unchanged preserves non-enumerable `_rawConditionMap`.
      return val;
    }
    const sanitizedItems: unknown[] = [];
    for (const item of val) {
      if (isMapLike(item)) {
        const mapped = extractSafeMapRecord(item);
        if (typeof mapped === "symbol") {
          return INVALID_JSON_CORE_INPUT;
        }
        sanitizedItems.push(mapped);
      } else {
        sanitizedItems.push(item);
      }
    }
    return sanitizedItems;
  }
  if (isMapLike(val)) {
    const mapped = extractSafeMapRecord(val);
    return typeof mapped === "symbol" ? INVALID_JSON_CORE_INPUT : mapped;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    return sanitizeFilterField(Array.from(val));
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    if (hasForbiddenCoreOwnKeys(val)) {
      return INVALID_JSON_CORE_INPUT;
    }
    const safeObj = copySafePlainRecord(val);
    return typeof safeObj === "symbol" ? INVALID_JSON_CORE_INPUT : safeObj;
  }
  return INVALID_JSON_CORE_INPUT;
};

export const extractCleanTopLevelRecord = (
  rawVal: unknown,
): Record<string, unknown> | symbol => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

const isCleanCodeModeBinaryOrDate = (val: object): boolean | null => {
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Date || tag === "[object Date]") {
    return (
      !Number.isNaN(Number(val)) &&
      Object.keys(val).length === 0 &&
      !hasForbiddenCoreOwnKeys(val)
    );
  }
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    tag === "[object Uint8Array]"
  ) {
    return !hasExtraContainerProperties(val, true) && !hasForbiddenCoreOwnKeys(val);
  }
  if (
    isArrayBuffer(val) ||
    tag === "[object SharedArrayBuffer]" ||
    val instanceof DataView ||
    tag === "[object DataView]" ||
    /^\[object (?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(tag)
  ) {
    return !hasExtraContainerProperties(val, false) && !hasForbiddenCoreOwnKeys(val);
  }
  return null;
};

const isSafeCodeModeMergeSet = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) {
    return false;
  }
  seen.add(val);
  try {
    for (const item of val) {
      if (!isSafeCodeModeMergePayload(item, seen)) {
        return false;
      }
    }
    return true;
  } finally {
    seen.delete(val);
  }
};

const isSafeCodeModeMergeMap = (
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) {
    return false;
  }
  seen.add(val);
  try {
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return false;
      }
      const key: unknown = entry[0];
      const childVal: unknown = entry[1];
      if (
        typeof key === "symbol" ||
        typeof key === "function" ||
        (typeof key === "object" && key !== null) ||
        FORBIDDEN_CORE_OWN_KEYS.has(String(key)) ||
        !isSafeCodeModeMergePayload(childVal, seen)
      ) {
        return false;
      }
    }
    return true;
  } finally {
    seen.delete(val);
  }
};

/**
 * Verify Code Mode `mergeData` payloads contain only finite JSON values,
 * clean Dates, clean binary buffers, and clean Arrays/Sets/Maps/plain objects
 * without cycles, sparse arrays, dirty extra properties, or forbidden own keys.
 */
export const isSafeCodeModeMergePayload = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean"
  ) {
    return true;
  }
  if (typeof val === "number") {
    return Number.isFinite(val);
  }
  if (typeof val !== "object" || seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return false;
  }
  const binaryOrDate = isCleanCodeModeBinaryOrDate(val);
  if (binaryOrDate !== null) {
    return binaryOrDate;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (hasExtraContainerProperties(items, true) || hasSparseArrayDeep(items)) {
      return false;
    }
    seen.add(val);
    const ok = items.every((item) => isSafeCodeModeMergePayload(item, seen));
    seen.delete(val);
    return ok;
  }
  if (isSetLike(val)) {
    return isSafeCodeModeMergeSet(val, seen);
  }
  if (isMapLike(val)) {
    return isSafeCodeModeMergeMap(val, seen);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  seen.add(val);
  let ok = true;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      !isSafeCodeModeMergePayload(val[k], seen)
    ) {
      ok = false;
      break;
    }
  }
  seen.delete(val);
  return ok;
};
