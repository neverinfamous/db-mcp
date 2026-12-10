/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_read_query`
 * and `sqlite_write_query`.
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects (`Date`, `RegExp`, `Error`, `URL`, `Map`, `Set`,
 * `Array`, `TypedArray`), dirty containers, `Symbol` keys, own
 * `__proto__`/`constructor`/`prototype`, cyclic structures, blank canonical
 * overrides, and Code Mode scalar/JSON/container coercions while resolving
 * documented registration aliases literally.
 */

import {
  hasExtraContainerProperties,
  hasForbiddenOwnKey,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when core query input contains disallowed non-plain objects, cycles, or dirty keys. */
export const INVALID_CORE_QUERY_INPUT = Symbol.for(
  "db-mcp.invalid-core-query-input",
);

export const FORBIDDEN_CORE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const CORE_QUERY_ALIAS_KEYS = [
  "sql",
  "statement",
  "q",
  "sqlQuery",
  "sql_query",
] as const;

export const CORE_PARAMS_ALIAS_KEYS = [
  "parameters",
  "values",
  "args",
  "queryParams",
  "query_params",
] as const;

export const CORE_LIMIT_ALIAS_KEYS = [
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
] as const;

export const CORE_CHUNK_SIZE_ALIAS_KEYS = ["chunk_size"] as const;

export const CORE_EXPECTED_VERSION_ALIAS_KEYS = [
  "version",
  "expected_version",
] as const;

const PARAMS_SLOT_KEYS = new Set<string>([
  "params",
  ...CORE_PARAMS_ALIAS_KEYS,
]);

const READ_QUERY_DIRECT_KEYS: readonly string[] = [
  "query",
  ...CORE_QUERY_ALIAS_KEYS,
  "params",
  ...CORE_PARAMS_ALIAS_KEYS,
  "cursor",
  "stream",
  "chunkSize",
  ...CORE_CHUNK_SIZE_ALIAS_KEYS,
  "limit",
  ...CORE_LIMIT_ALIAS_KEYS,
];

const WRITE_QUERY_DIRECT_KEYS: readonly string[] = [
  "query",
  ...CORE_QUERY_ALIAS_KEYS,
  "params",
  ...CORE_PARAMS_ALIAS_KEYS,
  "expectedVersion",
  ...CORE_EXPECTED_VERSION_ALIAS_KEYS,
];

const isSetValue = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

const isMapValue = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const isDateValue = (val: unknown): val is Date =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Date ||
    Object.prototype.toString.call(val) === "[object Date]");

const isUint8ArrayOrBuffer = (val: object): boolean =>
  Buffer.isBuffer(val) ||
  val instanceof Uint8Array ||
  Object.prototype.toString.call(val) === "[object Uint8Array]";

const isDataViewOrArrayBuffer = (val: object): boolean =>
  val instanceof DataView ||
  Object.prototype.toString.call(val) === "[object DataView]" ||
  isArrayBuffer(val);

/** Return `true` when `val` has any Symbol own key or forbidden prototype-pollution own key. */
export const hasForbiddenCoreOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val);

/**
 * Recursively detect cyclic references, non-plain objects, dirty containers,
 * Symbols, functions, and forbidden own keys inside Direct MCP query inputs.
 */
export const hasDirtyCoreDirectValue = (
  val: unknown,
  seen: WeakSet<object>,
  allowBindableObject: boolean,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val === "bigint") {
    return !allowBindableObject;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isSetValue(val) || isMapValue(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (allowBindableObject) {
    if (isDateValue(val)) {
      return Object.keys(val).length > 0 || Number.isNaN(val.getTime());
    }
    if (isUint8ArrayOrBuffer(val)) {
      return hasExtraContainerProperties(val, true);
    }
    if (isDataViewOrArrayBuffer(val)) {
      return hasExtraContainerProperties(val, false);
    }
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    let dirty = false;
    for (let i = 0; i < val.length; i++) {
      if (!(i in val) || hasDirtyCoreDirectValue(val[i], seen, false)) {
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
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      hasDirtyCoreDirectValue(val[k], seen, false)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
};

/** Direct registration preprocessor converting JSON `null` to `undefined` and shielding Symbols from Zod `"received symbol"` leaks. */
export const directCoreNullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Direct registration preprocessor for `params` (`null` -> `undefined`, shields Symbols without matching plain objects). */
export const directCoreRegistrationParams = (val: unknown): unknown =>
  val === null ? undefined : typeof val === "symbol" ? false : val;

/** Direct registration preprocessor for numeric fields (`null` -> `undefined`, `-0` -> `0`, shields Symbols without emitting sentinels). */
export const directCoreRegistrationNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  return val;
};

/** Direct preprocessor for numeric `limit` / `chunkSize` / `expectedVersion` (`null` -> `undefined`, `-0` -> `0`, rejects strings/BigInts/containers). */
export const coerceDirectCoreNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return INVALID_CORE_QUERY_INPUT;
};

// [INVARIANT]: Single-walk guard — root-verified bind parameter containers skip redundant deep walks in field preprocessors.
const verifiedDirectCoreBindParams = new WeakSet();

/**
 * Direct preprocessor for SQL bind parameters (`null` -> `undefined`, accepts
 * clean arrays or plain zero-arg records with SQLite bindable leaf values;
 * rejects JSON strings, `Set`, `Map`, `TypedArray`, top-level `Date`/`Buffer`/classes,
 * cyclic objects, extra array properties, sparse arrays, Symbols, and `__proto__`/`constructor`/`prototype`).
 */
export const coerceDirectCoreBindParams = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "object" && verifiedDirectCoreBindParams.has(val)) {
    return val;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenCoreOwnKeys(val)
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const seen = new WeakSet([val]);
    for (let i = 0; i < val.length; i++) {
      if (!(i in val) || hasDirtyCoreDirectValue(val[i], seen, true)) {
        return INVALID_CORE_QUERY_INPUT;
      }
    }
    verifiedDirectCoreBindParams.add(val);
    return val;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    if (hasForbiddenCoreOwnKeys(val)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const seen = new WeakSet([val]);
    const copy: Record<string, unknown> = {};
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      const child = val[k];
      if (
        FORBIDDEN_CORE_OWN_KEYS.has(k) ||
        hasDirtyCoreDirectValue(child, seen, true)
      ) {
        return INVALID_CORE_QUERY_INPUT;
      }
      copy[k] = child;
    }
    return copy;
  }
  return INVALID_CORE_QUERY_INPUT;
};

const resolveDirectAliasGroup = (
  record: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  const canonicalExists =
    Object.hasOwn(record, canonical) &&
    record[canonical] !== undefined;

  for (const alias of aliases) {
    if (!Object.hasOwn(record, alias)) continue;
    if (!canonicalExists && record[alias] !== undefined) {
      Object.defineProperty(record, canonical, {
        value: record[alias],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Reflect.deleteProperty(record, alias);
      // Canonical is now populated; remaining aliases are still deleted below
      for (const rest of aliases) {
        if (rest !== alias && Object.hasOwn(record, rest)) {
          Reflect.deleteProperty(record, rest);
        }
      }
      return;
    }
    Reflect.deleteProperty(record, alias);
  }
};

const extractAndCleanDirectCoreRecord = (
  rawVal: unknown,
  documentedKeySet: ReadonlySet<string>,
): Record<string, unknown> | symbol => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_CORE_QUERY_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const k in rawVal) {
    if (!Object.hasOwn(rawVal, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const child = rawVal[k];
    let safeChild = child;
    if (PARAMS_SLOT_KEYS.has(k)) {
      const coerced = coerceDirectCoreBindParams(child);
      if (coerced === INVALID_CORE_QUERY_INPUT) {
        return INVALID_CORE_QUERY_INPUT;
      }
      safeChild = coerced;
      if (typeof coerced === "object" && coerced !== null) {
        verifiedDirectCoreBindParams.add(coerced);
      }
    } else if (hasDirtyCoreDirectValue(child, seen, false)) {
      return INVALID_CORE_QUERY_INPUT;
    }
    if (documentedKeySet.has(k) && (safeChild === null || safeChild === undefined)) {
      continue;
    }
    Object.defineProperty(clean, k, {
      value: safeChild,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
};

let cachedReadQueryKeySet: ReadonlySet<string> | undefined;
let cachedWriteQueryKeySet: ReadonlySet<string> | undefined;

/** Direct MCP preprocessor for `sqlite_read_query` (strict plain object, literal aliases). */
export const preprocessReadQueryDirectInput = (rawVal: unknown): unknown => {
  cachedReadQueryKeySet ??= new Set(READ_QUERY_DIRECT_KEYS);
  const clean = extractAndCleanDirectCoreRecord(rawVal, cachedReadQueryKeySet);
  if (!isRecord(clean)) {
    return clean;
  }

  resolveDirectAliasGroup(clean, "query", CORE_QUERY_ALIAS_KEYS);
  resolveDirectAliasGroup(clean, "params", CORE_PARAMS_ALIAS_KEYS);
  resolveDirectAliasGroup(clean, "limit", CORE_LIMIT_ALIAS_KEYS);
  resolveDirectAliasGroup(clean, "chunkSize", CORE_CHUNK_SIZE_ALIAS_KEYS);
  return clean;
};

/** Direct MCP preprocessor for `sqlite_write_query` (strict plain object, literal aliases). */
export const preprocessWriteQueryDirectInput = (rawVal: unknown): unknown => {
  cachedWriteQueryKeySet ??= new Set(WRITE_QUERY_DIRECT_KEYS);
  const clean = extractAndCleanDirectCoreRecord(rawVal, cachedWriteQueryKeySet);
  if (!isRecord(clean)) {
    return clean;
  }

  resolveDirectAliasGroup(clean, "query", CORE_QUERY_ALIAS_KEYS);
  resolveDirectAliasGroup(clean, "params", CORE_PARAMS_ALIAS_KEYS);
  resolveDirectAliasGroup(
    clean,
    "expectedVersion",
    CORE_EXPECTED_VERSION_ALIAS_KEYS,
  );
  return clean;
};
