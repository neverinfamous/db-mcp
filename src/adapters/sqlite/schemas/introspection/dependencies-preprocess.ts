/**
 * Direct MCP & Code Mode Input Preprocessors for Introspection Graph Tools
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/introspection/dependencies.ts` avoids circular ESM imports with
 * `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_GRAPH_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-graph-direct-input",
);

const FORBIDDEN_GRAPH_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const DEPENDENCY_GRAPH_DIRECT_KEYS: readonly string[] = [
  "table",
  "includeRowCounts",
  "nodesOnly",
  "excludeSystemTables",
];

const TOPOLOGICAL_SORT_DIRECT_KEYS: readonly string[] = [
  "direction",
  "excludeSystemTables",
];

const CASCADE_SIMULATOR_DIRECT_OPTIONAL_KEYS: readonly string[] = [
  "operation",
  "compact",
  "excludeSystemTables",
  "includeEstimatedRows",
];

const hasForbiddenOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_GRAPH_OWN_KEYS.has(key),
  );

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

const isSetLike = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Set) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    Set.prototype.values.call(val);
    return true;
  } catch {
    return false;
  }
};

const isMapLike = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Map) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    Map.prototype.entries.call(val);
    return true;
  } catch {
    return false;
  }
};

const hasDirtyDirectArray = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (
    seen.has(arr) ||
    hasExtraContainerProperties(arr, true) ||
    hasForbiddenOwnKeys(arr)
  ) {
    return true;
  }
  seen.add(arr);
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      seen.delete(arr);
      return true;
    }
    const item = arr[i];
    if (
      isDirtyPrimitive(item) ||
      (typeof item === "number" && !Number.isFinite(item))
    ) {
      seen.delete(arr);
      return true;
    }
    if (typeof item === "object" && item !== null) {
      if (!Array.isArray(item) || hasDirtyDirectArray(item, seen)) {
        seen.delete(arr);
        return true;
      }
    }
  }
  seen.delete(arr);
  return false;
};

const hasDirtyCodeModeFieldValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val === "number") return !Number.isFinite(val);
  if (typeof val !== "object") return false;
  if (seen.has(val)) return true;
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true) || hasForbiddenOwnKeys(val)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (!(i in val) || hasDirtyCodeModeFieldValue(val[i], seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false) || hasForbiddenOwnKeys(val)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDirtyCodeModeFieldValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    if (hasForbiddenOwnKeys(val)) return true;
    seen.add(val);
    for (const v of Object.values(val)) {
      if (hasDirtyCodeModeFieldValue(v, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  return true;
};

/** Convert JSON `null` to `undefined` and shield Symbols for optional Direct MCP registration slots. */
export const directGraphNullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Code Mode boolean coercer (`true`/`false`/`1`/`0`/`1n`/`0n`, `null` -> `undefined`). */
export const coerceGraphBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return Object.freeze({});
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

/** Code Mode unwrapper for 1-element string containers and `[schema, table]`/`[table, schema]` tuples. */
export const unwrapSingleStringOrSchemaTuple = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "symbol") return Object.freeze({});
  const items = isSetLike(val)
    ? !hasExtraContainerProperties(val, false) && !hasForbiddenOwnKeys(val)
      ? Array.from(val)
      : undefined
    : Array.isArray(val)
      ? !hasExtraContainerProperties(val, true) && !hasForbiddenOwnKeys(val)
        ? val
        : undefined
      : undefined;
  if (items !== undefined) {
    if (items.length === 1 && typeof items[0] === "string") {
      return items[0];
    }
    if (
      items.length === 2 &&
      typeof items[0] === "string" &&
      typeof items[1] === "string"
    ) {
      const s0 = items[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const s1 = items[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      if (["main", "temp"].includes(s0.toLowerCase())) {
        return s0.toLowerCase() === "main" ? items[1] : `${s0}.${items[1]}`;
      }
      if (["main", "temp"].includes(s1.toLowerCase())) {
        return s1.toLowerCase() === "main" ? items[0] : `${s1}.${items[0]}`;
      }
    }
  }
  return val;
};

/** Code Mode normalizer for `sqlite_topological_sort.direction`. */
export const normalizeTopologicalDirection = (val: unknown): unknown => {
  const unwrapped = unwrapSingleStringOrSchemaTuple(val);
  if (unwrapped === null) return undefined;
  if (typeof unwrapped === "string") {
    const lower = unwrapped
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, " ");
    if (lower === "create table" || lower === "create tables") {
      return "create";
    }
    if (lower === "drop table" || lower === "drop tables") {
      return "drop";
    }
    return lower;
  }
  return unwrapped;
};

const preprocessDirectGraphObject = (
  rawVal: unknown,
  documentedKeys: readonly string[],
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenOwnKeys(rawVal)
  ) {
    return INVALID_GRAPH_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_GRAPH_OWN_KEYS.has(k) ||
      isDirtyPrimitive(v) ||
      (typeof v === "number" && !Number.isFinite(v))
    ) {
      return INVALID_GRAPH_DIRECT_INPUT;
    }
    if (typeof v === "object" && v !== null) {
      if (!Array.isArray(v) || hasDirtyDirectArray(v, seen)) {
        return INVALID_GRAPH_DIRECT_INPUT;
      }
    }
    if (documentedKeys.includes(k) && (v === null || v === undefined)) {
      continue;
    }
    Object.defineProperty(clean, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
};

/** Direct MCP preprocessor for `sqlite_dependency_graph`. */
export const preprocessDependencyGraphDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectGraphObject(rawVal, DEPENDENCY_GRAPH_DIRECT_KEYS);

/** Direct MCP preprocessor for `sqlite_topological_sort`. */
export const preprocessTopologicalSortDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectGraphObject(rawVal, TOPOLOGICAL_SORT_DIRECT_KEYS);

/** Direct MCP preprocessor for `sqlite_cascade_simulator`. */
export const preprocessCascadeSimulatorDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectGraphObject(rawVal, CASCADE_SIMULATOR_DIRECT_OPTIONAL_KEYS);

/** Code Mode normalizer for `sqlite_cascade_simulator.operation`. */
export const normalizeCascadeOperation = (val: unknown): unknown => {
  const unwrapped = unwrapSingleStringOrSchemaTuple(val);
  if (unwrapped === null) return undefined;
  if (typeof unwrapped === "string") {
    const upper = unwrapped
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, " ");
    if (upper === "DROP TABLE") return "DROP";
    if (upper === "DELETE FROM" || upper === "DEL" || upper === "REMOVE") {
      return "DELETE";
    }
    if (upper === "TRUNC") return "TRUNCATE";
    if (upper === "UPD") return "UPDATE";
    return upper;
  }
  return unwrapped;
};

/** True when a Code Mode input container can be safely mapped by `mapStrictAliases`. */
export const isMappableIntrospectionContainer = (val: unknown): boolean => {
  if (isPlainZeroArgObject(val)) {
    return !hasForbiddenOwnKeys(val);
  }
  if (isMapLike(val)) {
    return !hasExtraContainerProperties(val, false) && !hasForbiddenOwnKeys(val);
  }
  return false;
};

/** Code Mode top-level container preprocessor (`undefined` -> `{}`, `Map` -> plain object, dirty-key guard). */
export const preprocessGraphCodeModeContainer = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (isMapLike(rawVal)) {
    if (
      hasExtraContainerProperties(rawVal, false) ||
      hasForbiddenOwnKeys(rawVal)
    ) {
      return INVALID_GRAPH_DIRECT_INPUT;
    }
    const seen = new WeakSet([rawVal]);
    const clean: Record<string, unknown> = {};
    for (const entry of rawVal) {
      if (!Array.isArray(entry) || entry.length < 2) {
        continue;
      }
      const rawKey: unknown = entry[0];
      const val: unknown = entry[1];
      if (
        typeof rawKey === "symbol" ||
        (typeof rawKey === "object" && rawKey !== null)
      ) {
        return INVALID_GRAPH_DIRECT_INPUT;
      }
      const key = String(rawKey);
      if (
        FORBIDDEN_GRAPH_OWN_KEYS.has(key) ||
        hasDirtyCodeModeFieldValue(val, seen)
      ) {
        return INVALID_GRAPH_DIRECT_INPUT;
      }
      Object.defineProperty(clean, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return clean;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenOwnKeys(rawVal)
  ) {
    return INVALID_GRAPH_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_GRAPH_OWN_KEYS.has(k) ||
      hasDirtyCodeModeFieldValue(v, seen)
    ) {
      return INVALID_GRAPH_DIRECT_INPUT;
    }
    Object.defineProperty(clean, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
};
