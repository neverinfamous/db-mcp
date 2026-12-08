/**
 * Shared Deep Dirty-Input Guards & Registration Coercers for JSONB Storage,
 * Normalize Column, and Security Scan Preprocessors.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `jsonb-storage-preprocess.ts`).
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  coerceOptionalExpectedVersion,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { hasSparseArrayDeep } from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  coerceJsonConditionsValue,
  coerceNullableWhereString,
} from "./select-query-preprocess.js";
import { normalizeCleanMapCondition } from "./validate-extract-preprocess.js";
import { isMapLike, isSetLike } from "./validate-merge-preprocess.js";

const isCleanBinaryOrDate = (val: object): boolean => {
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Date) {
    return !Number.isNaN(val.getTime()) && Object.keys(val).length === 0;
  }
  if (tag === "[object Date]") {
    return Object.keys(val).length === 0;
  }
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    tag === "[object Uint8Array]"
  ) {
    return !hasExtraContainerProperties(val, true);
  }
  if (
    val instanceof DataView ||
    tag === "[object DataView]" ||
    isArrayBuffer(val)
  ) {
    return !hasExtraContainerProperties(val, false);
  }
  return false;
};

/**
 * Recursively reject dirty containers, sparse arrays, non-plain prototypes,
 * Symbols, functions, WeakSet cycles, and own `__proto__`/`constructor`/`prototype`.
 */
export const hasDeepDirtyOrProto = (
  val: unknown,
  allowBinaryOrDate: boolean,
  seen = new WeakSet(),
): boolean => {
  if (typeof val !== "object" || val === null) {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true) || hasSparseArrayDeep(val)) {
      return true;
    }
    seen.add(val);
    const bad = val.some((item) =>
      hasDeepDirtyOrProto(item, allowBinaryOrDate, seen),
    );
    seen.delete(val);
    return bad;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDeepDirtyOrProto(item, allowBinaryOrDate, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        seen.delete(val);
        return true;
      }
      const [k, v]: [unknown, unknown] = entry;
      if (
        typeof k === "symbol" ||
        typeof k === "function" ||
        (typeof k === "object" && k !== null) ||
        FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
        hasDeepDirtyOrProto(v, allowBinaryOrDate, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    let bad = false;
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (hasDeepDirtyOrProto(val[k], allowBinaryOrDate, seen)) {
        bad = true;
        break;
      }
    }
    seen.delete(val);
    return bad;
  }
  return !(allowBinaryOrDate && isCleanBinaryOrDate(val));
};

/** Strictly coerce `expectedVersion` without mapping blank strings to `undefined`. */
export const coerceJsonbExpectedVersion = (val: unknown): unknown => {
  const coerced = coerceOptionalExpectedVersion(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Registration-side coercer for `conditions` and its aliases (`condition`, `filter`). */
export const coerceJsonbConditionsReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyOrProto(val, true)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (isMapLike(val)) {
    const safeMap = extractSafeMapRecord(val);
    if (typeof safeMap === "symbol" || safeMap === undefined) {
      return INVALID_JSON_CORE_INPUT;
    }
    return coerceJsonConditionsValue(safeMap);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) {
      return val;
    }
    return coerceJsonConditionsValue(val.map(normalizeCleanMapCondition));
  }
  return coerceJsonConditionsValue(val);
};

/** Registration-side coercer for `whereClause` and its aliases (`where`, `where_clause`). */
export const coerceJsonbWhereReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyOrProto(val, true)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof val === "string") {
    return coerceNullableWhereString(val);
  }
  return coerceJsonbConditionsReg(val);
};
