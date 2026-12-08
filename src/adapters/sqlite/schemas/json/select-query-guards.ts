import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { extractSafeMapRecord } from "../core/upsert-and-batch-coercion.js";
import { unwrapCleanListContainer } from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { isSetOrMap } from "../../../../utils/conditions-polymorphism.js";

export const INVALID_FILTER_PATHS_VALUE = Symbol("INVALID_FILTER_PATHS_VALUE");
export const INVALID_PATHS_VALUE = Symbol("INVALID_PATHS_VALUE");

export type SelectQueryAliasGroup = readonly [
  canonical: string,
  aliases: readonly string[],
];
export type DirtyContext = "none" | "condition" | "filterPaths";

export const CONDITION_CONTEXT_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "where_clause",
]);

export const FILTER_PATH_CONTEXT_KEYS = new Set<string>([
  "filterPaths",
  "filters",
  "filter_paths",
]);

export const PATH_CONTEXT_KEYS = new Set<string>([
  "paths",
  "path",
  "selectPaths",
  "select_paths",
  "selectPath",
  "select_path",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "keys",
]);

const SHARED_SELECT_QUERY_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  [
    "table",
    [
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
    ],
  ],
  ["schema", ["database", "db", "alias"]],
  [
    "column",
    [
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
    ],
  ],
  ["conditions", ["condition", "filter"]],
  ["whereClause", ["where", "where_clause"]],
  [
    "limit",
    ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k"],
  ],
  ["offset", ["skip", "pageOffset", "page_offset"]],
];

export const SELECT_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  ...SHARED_SELECT_QUERY_ALIAS_GROUPS,
  [
    "paths",
    [
      "path",
      "selectPaths",
      "select_paths",
      "selectPath",
      "select_path",
      "jsonPath",
      "json_path",
      "jsonPaths",
      "json_paths",
      "keys",
    ],
  ],
];

export const QUERY_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  ...SHARED_SELECT_QUERY_ALIAS_GROUPS,
  ["filterPaths", ["filters", "filter_paths"]],
  [
    "selectPaths",
    [
      "paths",
      "path",
      "selectPath",
      "select_path",
      "select_paths",
      "jsonPath",
      "json_path",
      "jsonPaths",
      "json_paths",
      "keys",
    ],
  ],
];

/**
 * Type guard checking native or cross-realm Set containers.
 */
export function isSetLike(val: unknown): val is ReadonlySet<unknown> {
  return (
    val instanceof Set ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Set]")
  );
}

/**
 * Type guard checking native or cross-realm Map containers.
 */
export function isMapLike(val: unknown): val is ReadonlyMap<unknown, unknown> {
  return (
    val instanceof Map ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Map]")
  );
}

/**
 * Detect own symbols or own `__proto__`/`constructor`/`prototype` properties on objects and containers.
 */
export function hasDirtyObjectMeta(obj: object): boolean {
  return hasForbiddenCoreOwnKeys(obj);
}

function hasArrayExtraOwnProps(
  arr: readonly unknown[],
  allowRawMap: boolean,
): boolean {
  if (hasDirtyObjectMeta(arr)) {
    return true;
  }
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.hasOwn(arr, i)) {
      return true;
    }
  }
  for (const name of Object.getOwnPropertyNames(arr)) {
    if (name === "length") {
      continue;
    }
    if (allowRawMap && name === "_rawConditionMap") {
      const desc = Object.getOwnPropertyDescriptor(arr, "_rawConditionMap");
      if (desc?.enumerable === false) {
        continue;
      }
    }
    const idx = Number(name);
    if (!Number.isInteger(idx) || idx < 0 || String(idx) !== name) {
      return true;
    }
  }
  return false;
}

function classifyTypedOrDateBindValue(
  val: object,
): "clean" | "dirty" | "not_bindable" {
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Date || tag === "[object Date]") {
    const validTime = !(val instanceof Date) || !Number.isNaN(val.getTime());
    return validTime && Object.keys(val).length === 0 ? "clean" : "dirty";
  }
  if (ArrayBuffer.isView(val)) {
    return hasExtraContainerProperties(val, true) ? "dirty" : "clean";
  }
  if (
    isArrayBuffer(val) ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]" ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  ) {
    const allowIdx = tag !== "[object ArrayBuffer]" &&
      tag !== "[object SharedArrayBuffer]" &&
      tag !== "[object DataView]";
    return hasExtraContainerProperties(val, allowIdx) ? "dirty" : "clean";
  }
  return "not_bindable";
}

/**
 * Recursively reject symbols, functions, circular references, sparse/extra-prop arrays,
 * own `__proto__`/`constructor`/`prototype`, non-string Map keys, and disallowed class instances.
 */
export function hasDeepDirtyValue(
  val: unknown,
  context: DirtyContext,
  stack = new WeakSet(),
): boolean {
  if (val === null || typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (stack.has(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    if (hasArrayExtraOwnProps(items, context === "condition")) {
      return true;
    }
    stack.add(val);
    const dirty = items.some((item) => hasDeepDirtyValue(item, context, stack));
    stack.delete(val);
    return dirty;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false) || hasDirtyObjectMeta(val)) {
      return true;
    }
    stack.add(val);
    for (const item of Array.from(val)) {
      if (hasDeepDirtyValue(item, context, stack)) {
        stack.delete(val);
        return true;
      }
    }
    stack.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false) || hasDirtyObjectMeta(val)) {
      return true;
    }
    stack.add(val);
    for (const [k, v] of Array.from(val)) {
      if (
        typeof k !== "string" ||
        FORBIDDEN_CORE_OWN_KEYS.has(k) ||
        hasDeepDirtyValue(v, context, stack)
      ) {
        stack.delete(val);
        return true;
      }
    }
    stack.delete(val);
    return false;
  }
  if (hasDirtyObjectMeta(val)) {
    return true;
  }
  if (context !== "none") {
    const bindStatus = classifyTypedOrDateBindValue(val);
    if (bindStatus !== "not_bindable") {
      return bindStatus === "dirty";
    }
  }
  if (!isPlainZeroArgObject(val) || isDisallowedValueObject(val)) {
    return true;
  }
  stack.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (hasDeepDirtyValue(val[k], context, stack)) {
      stack.delete(val);
      return true;
    }
  }
  stack.delete(val);
  return false;
}

/**
 * Type guard verifying plain null- or Object-prototype records without dirty metadata.
 */
export function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  if (isDisallowedValueObject(val) || hasDirtyObjectMeta(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Shallow-copy own enumerable string properties without invoking prototype setters.
 */
export function copyOwnStringProperties(
  raw: Record<string, unknown>,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    return INVALID_JSON_CORE_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const key in raw) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    if (key === "__proto__") {
      Object.defineProperty(out, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Extract top-level parameter object (plus clean Map containers in Code Mode).
 */
export function extractSafeTopLevelRecord(
  raw: unknown,
  isCodeMode: boolean,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  if (isCodeMode && isMapLike(raw)) {
    if (hasExtraContainerProperties(raw, false) || hasDirtyObjectMeta(raw)) {
      return INVALID_JSON_CORE_INPUT;
    }
    const mapped = extractSafeMapRecord(raw);
    return mapped === undefined || typeof mapped === "symbol"
      ? INVALID_JSON_CORE_INPUT
      : mapped;
  }
  if (!isPlainRecord(raw)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return copyOwnStringProperties(raw);
}

/**
 * Collapse documented alias keys onto their canonical property names (canonical takes precedence).
 */
export function moveAliasGroups(
  target: Record<string, unknown>,
  groups: readonly SelectQueryAliasGroup[],
): Record<string, unknown> {
  const entries = new Map<string, unknown>();
  for (const key in target) {
    if (Object.hasOwn(target, key)) entries.set(key, target[key]);
  }
  for (const [canonical, aliases] of groups) {
    let current = entries.get(canonical);
    for (const alias of aliases) {
      if (!entries.has(alias)) {
        continue;
      }
      const aliasValue = entries.get(alias);
      if (
        (current === undefined || current === null) &&
        aliasValue !== undefined &&
        aliasValue !== null
      ) {
        entries.set(canonical, aliasValue);
        current = aliasValue;
      }
      entries.delete(alias);
    }

    if (entries.has(canonical) && (current === undefined || current === null)) {
      entries.delete(canonical);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (key === "__proto__") {
      Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Unwrap single-element string Array/Set containers for Code Mode convenience calls.
 */
export function unwrapSingleStringFieldsSafe(
  target: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  for (const field of fields) {
    const val = target[field];
    if (val === undefined || val === null) {
      continue;
    }
    const items = unwrapCleanListContainer(val);
    if (typeof items === "symbol") {
      return false;
    }
    if (items?.length === 1 && typeof items[0] === "string") {
      Object.defineProperty(target, field, {
        value: items[0],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return true;
}

/**
 * Unpack `[schema, table]` 2-tuples in Code Mode when `schema` is omitted.
 */
export function unpackSchemaTableTuple(target: Record<string, unknown>): void {
  if (target["schema"] !== undefined) {
    return;
  }
  const items = unwrapCleanListContainer(target["table"]);
  if (
    Array.isArray(items) &&
    items.length === 2 &&
    typeof items[0] === "string" &&
    typeof items[1] === "string"
  ) {
    target["schema"] = items[0];
    target["table"] = items[1];
  }
}

/**
 * Reject Set/Map containers on condition/where parameters outside Code Mode.
 */
export function hasDisallowedDirectConditionContainer(val: unknown): boolean {
  if (isSetOrMap(val)) {
    return true;
  }
  return Array.isArray(val) && val.some(isMapLike);
}

/**
 * Reject nested Set/Map containers inside `filterPaths` outside Code Mode.
 */
export function hasDisallowedDirectFilterPathsContainer(
  val: unknown,
  stack = new WeakSet(),
): boolean {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (stack.has(val)) {
    return false;
  }
  if (isSetOrMap(val)) {
    return true;
  }
  stack.add(val);
  if (Array.isArray(val)) {
    const hasContainer = val.some((item) =>
      hasDisallowedDirectFilterPathsContainer(item, stack),
    );
    stack.delete(val);
    return hasContainer;
  }
  if (isPlainRecord(val)) {
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (hasDisallowedDirectFilterPathsContainer(val[k], stack)) {
        stack.delete(val);
        return true;
      }
    }
  }
  stack.delete(val);
  return false;
}
