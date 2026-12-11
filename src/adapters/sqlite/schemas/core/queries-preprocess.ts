/**
 * Core Query Code Mode Input Preprocessing, Coercion & Alias Normalization
 *
 * Cycle-free Code Mode preprocessors (no imports from `tools/` or `codemode/`).
 * Handles flexible container unwrapping (`Map`/`Set`/non-byte `TypedArray`),
 * JSON string parameter parsing, scalar coercions, and alias resolution while
 * rejecting dirty containers, cycles, Symbol keys, and prototype-pollution keys.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  CORE_CHUNK_SIZE_ALIAS_KEYS,
  CORE_EXPECTED_VERSION_ALIAS_KEYS,
  CORE_LIMIT_ALIAS_KEYS,
  CORE_PARAMS_ALIAS_KEYS,
  CORE_QUERY_ALIAS_KEYS,
  FORBIDDEN_CORE_OWN_KEYS,
  INVALID_CORE_QUERY_INPUT,
  hasForbiddenCoreOwnKeys,
} from "./queries-direct-preprocess.js";

import {
  isIterableArrayBufferView,
  isMapLike,
  isSetLike,
} from "../schema-container-guards.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
} from "./queries-scalar-coercion.js";

const READ_QUERY_OPTIONAL_STRIP_KEYS = ["cursor", "stream"] as const;

export { INVALID_CORE_QUERY_INPUT, coerceBoolean, coerceNumber, nullToUndefined };

/** Check for cyclic references, Symbol keys, or forbidden prototype-pollution own keys. */
export const hasUnsafeCodeModeGraph = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    let dirty = false;
    for (let i = 0; i < val.length; i++) {
      if (!(i in val) || hasUnsafeCodeModeGraph(val[i], seen)) {
        dirty = true;
        break;
      }
    }
    seen.delete(val);
    return dirty;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasUnsafeCodeModeGraph(item, seen)) {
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
    for (const [k, v] of val) {
      if (
        typeof k === "symbol" ||
        (typeof k === "object" && k !== null) ||
        FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
        hasUnsafeCodeModeGraph(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k) || hasUnsafeCodeModeGraph(val[k], seen)) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

// [INVARIANT]: Single-walk guard — root-verified Code Mode bind parameter containers skip redundant deep walks in field preprocessors.
const verifiedCodeModeBindParams = new WeakSet();

/** Copy own enumerable properties of a plain record while rejecting Symbol, forbidden, or cyclic keys. */
const copySafePlainRecord = (
  obj: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  if (hasUnsafeCodeModeGraph(obj, new WeakSet())) {
    return INVALID_CORE_QUERY_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    copy[k] = obj[k];
  }
  return copy;
};

/** Extract a safe plain record from a Map while rejecting dirty properties, cycles, or unsafe keys. */
const extractSafeMapRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenCoreOwnKeys(mapVal)
  ) {
    return INVALID_CORE_QUERY_INPUT;
  }
  const seen = new WeakSet([mapVal]);
  const copy: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (typeof k === "symbol" || (typeof k === "object" && k !== null)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const keyStr = String(k);
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(keyStr) ||
      hasUnsafeCodeModeGraph(v, seen)
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    Object.defineProperty(copy, keyStr, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

const coerceBindParamJsonString = (val: string): unknown => {
  const trimmed = val.trim();
  if (
    !(trimmed.startsWith("[") && trimmed.endsWith("]")) &&
    !(trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return val;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return hasUnsafeCodeModeGraph(parsed, new WeakSet())
        ? INVALID_CORE_QUERY_INPUT
        : parsed;
    }
    if (isRecord(parsed)) {
      if (
        hasForbiddenCoreOwnKeys(parsed) ||
        hasUnsafeCodeModeGraph(parsed, new WeakSet())
      ) {
        return INVALID_CORE_QUERY_INPUT;
      }
      return parsed;
    }
  } catch {
    // Leave as original string so Zod rejects invalid JSON string for params
  }
  return val;
};

/**
 * Normalize SQL bind parameters from arrays, plain objects, clean Sets/Maps,
 * non-byte TypedArrays, or JSON-encoded strings while rejecting dirty/unsafe objects.
 */
export const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol" || typeof val === "function") {
    return INVALID_CORE_QUERY_INPUT;
  }
  if (Array.isArray(val)) {
    if (verifiedCodeModeBindParams.has(val)) {
      return val;
    }
    if (
      hasExtraContainerProperties(val, true) ||
      hasUnsafeCodeModeGraph(val, new WeakSet())
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    verifiedCodeModeBindParams.add(val);
    return val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenCoreOwnKeys(val) ||
      hasUnsafeCodeModeGraph(val, new WeakSet())
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return extractSafeMapRecord(val);
  }
  if (ArrayBuffer.isView(val)) {
    if (
      !(val instanceof DataView) &&
      !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
      !(val instanceof Uint8Array) &&
      isIterableArrayBufferView(val)
    ) {
      if (
        hasExtraContainerProperties(val, true) ||
        hasForbiddenCoreOwnKeys(val)
      ) {
        return INVALID_CORE_QUERY_INPUT;
      }
      return Array.from<unknown>(val);
    }
    return INVALID_CORE_QUERY_INPUT;
  }
  if (typeof val === "object") {
    if (!isPlainZeroArgObject(val)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    if (
      hasForbiddenCoreOwnKeys(val) ||
      hasUnsafeCodeModeGraph(val, new WeakSet())
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    return val;
  }
  if (typeof val === "string") {
    return coerceBindParamJsonString(val);
  }
  return val;
};

/** Extract a safe plain object record at Code Mode input boundary, rejecting non-plain types. */
export const extractSafeCoreQueryRecord = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    typeof rawVal === "bigint"
  ) {
    return INVALID_CORE_QUERY_INPUT;
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (isPlainZeroArgObject(rawVal)) {
    return copySafePlainRecord(rawVal);
  }
  if (isMapLike(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  return INVALID_CORE_QUERY_INPUT;
};

/** Resolve query string aliases while letting non-blank canonical `query` win. */
const resolveQueryAliases = (target: Record<string, unknown>): void => {
  const canonical = target["query"];
  if (canonical === null) {
    Reflect.deleteProperty(target, "query");
  }

  const current = target["query"];
  if (current === undefined) {
    let firstDefinedAlias: unknown;
    let hasDefinedAlias = false;
    let firstNonBlankAlias: string | undefined;

    for (const alias of CORE_QUERY_ALIAS_KEYS) {
      const val = target[alias];
      if (val !== undefined && val !== null) {
        if (!hasDefinedAlias) {
          firstDefinedAlias = val;
          hasDefinedAlias = true;
        }
        if (
          firstNonBlankAlias === undefined &&
          typeof val === "string" &&
          val.trim().length > 0
        ) {
          firstNonBlankAlias = val;
        }
      }
    }

    if (firstNonBlankAlias !== undefined) {
      target["query"] = firstNonBlankAlias;
    } else if (hasDefinedAlias) {
      target["query"] = firstDefinedAlias;
    }
  } else if (typeof current === "string" && current.trim().length === 0) {
    // Preserve explicit empty `query` unless a non-blank query alias was also supplied.
    for (const alias of CORE_QUERY_ALIAS_KEYS) {
      const val = target[alias];
      if (typeof val === "string" && val.trim().length > 0) {
        target["query"] = val;
        break;
      }
    }
  }

  for (const alias of CORE_QUERY_ALIAS_KEYS) {
    if (Object.hasOwn(target, alias)) {
      Reflect.deleteProperty(target, alias);
    }
  }
};

/** Resolve canonical optional field from alias list, dropping nullish canonical/alias entries. */
const resolveOptionalAliasGroup = (
  target: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canonical = target[canonicalKey];
  if (canonical === null || canonical === undefined) {
    if (Object.hasOwn(target, canonicalKey)) {
      Reflect.deleteProperty(target, canonicalKey);
    }
    for (const alias of aliasKeys) {
      const val = target[alias];
      if (val !== null && val !== undefined) {
        target[canonicalKey] = val;
        break;
      }
    }
  }
  for (const alias of aliasKeys) {
    if (Object.hasOwn(target, alias)) {
      Reflect.deleteProperty(target, alias);
    }
  }
};

/** Preprocess Code Mode handler input for `sqlite_read_query`. */
export const preprocessReadQueryInput = (rawVal: unknown): unknown => {
  const safe = extractSafeCoreQueryRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  resolveQueryAliases(safe);
  resolveOptionalAliasGroup(safe, "params", CORE_PARAMS_ALIAS_KEYS);
  resolveOptionalAliasGroup(safe, "limit", CORE_LIMIT_ALIAS_KEYS);
  resolveOptionalAliasGroup(safe, "chunkSize", CORE_CHUNK_SIZE_ALIAS_KEYS);

  for (const optKey of READ_QUERY_OPTIONAL_STRIP_KEYS) {
    if (
      Object.hasOwn(safe, optKey) &&
      (safe[optKey] === null || safe[optKey] === undefined)
    ) {
      Reflect.deleteProperty(safe, optKey);
    }
  }

  if (Array.isArray(safe["params"])) {
    verifiedCodeModeBindParams.add(safe["params"]);
  }

  return safe;
};

/** Preprocess Code Mode handler input for `sqlite_write_query`. */
export const preprocessWriteQueryInput = (rawVal: unknown): unknown => {
  const safe = extractSafeCoreQueryRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  resolveQueryAliases(safe);
  resolveOptionalAliasGroup(safe, "params", CORE_PARAMS_ALIAS_KEYS);
  resolveOptionalAliasGroup(
    safe,
    "expectedVersion",
    CORE_EXPECTED_VERSION_ALIAS_KEYS,
  );

  if (Array.isArray(safe["params"])) {
    verifiedCodeModeBindParams.add(safe["params"]);
  }

  return safe;
};
