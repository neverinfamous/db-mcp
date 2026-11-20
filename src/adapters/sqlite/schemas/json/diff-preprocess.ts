/**
 * JSON Diff Preprocessing Helpers
 *
 * Implements dirty-container & own-`__proto__` guards, alias promotion,
 * single-element container unwrapping, `paths` resolution, schema+table folding,
 * Code Mode gating, and condition polymorphism normalization for `sqlite_json_diff`.
 */

import {
  mergeConditionStringIntoWhereClause,
  resolveConditionsPolymorphism,
} from "../../../../utils/conditions-polymorphism.js";
import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isRecord,
} from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../../../../utils/validate-json-path.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { promoteAliasGroups } from "./admin-collection-coercers.js";
import {
  hasSparseArrayDeep,
  stripLeadingWhereSql,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { preprocessJsonDiffDirectInput } from "./diff-direct-preprocess.js";
import { hasDirtyContainer } from "./validate-extract-preprocess.js";
import { isMapLike, isSetLike } from "./validate-merge-preprocess.js";
import {
  JSON_DIFF_ALIAS_GROUPS,
  JSON_DIFF_COLUMN_ALIASES,
  JSON_DIFF_CONDITIONS_ALIASES,
  JSON_DIFF_LIMIT_ALIASES,
  JSON_DIFF_OFFSET_ALIASES,
  JSON_DIFF_ONLY_DIFF_ALIASES,
  JSON_DIFF_PATH1_ALIASES,
  JSON_DIFF_PATH2_ALIASES,
  JSON_DIFF_PATHS_ALIASES,
  JSON_DIFF_SCHEMA_ALIASES,
  JSON_DIFF_TABLE_ALIASES,
  JSON_DIFF_WHERE_ALIASES,
  coerceDiffBoolean,
  coerceDiffInteger,
} from "./diff-aliases.js";

export { preprocessJsonDiffDirectInput };

const DIFF_NULLABLE_KEYS = new Set<string>([
  "table",
  ...JSON_DIFF_TABLE_ALIASES,
  "schema",
  ...JSON_DIFF_SCHEMA_ALIASES,
  "column",
  ...JSON_DIFF_COLUMN_ALIASES,
  "path1",
  ...JSON_DIFF_PATH1_ALIASES,
  "path2",
  ...JSON_DIFF_PATH2_ALIASES,
  "paths",
  ...JSON_DIFF_PATHS_ALIASES,
  "conditions",
  ...JSON_DIFF_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_DIFF_WHERE_ALIASES,
  "limit",
  ...JSON_DIFF_LIMIT_ALIASES,
  "offset",
  ...JSON_DIFF_OFFSET_ALIASES,
  "onlyDifferences",
  ...JSON_DIFF_ONLY_DIFF_ALIASES,
]);

const DIFF_STRING_UNWRAP_FIELDS = [
  "table",
  "schema",
  "column",
  "path1",
  "path2",
  "whereClause",
] as const;

const CONDITION_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "where_clause",
]);

function isCleanBinaryOrDateForDiff(val: object): boolean {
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
}

function isSafeTopLevelPlainObject(
  val: unknown,
): val is Record<string, unknown> {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (
    Array.isArray(val) ||
    isSetLike(val) ||
    isMapLike(val) ||
    ArrayBuffer.isView(val) ||
    isArrayBuffer(val) ||
    isDisallowedValueObject(val) ||
    !isRecord(val)
  ) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return (
    (proto === Object.prototype || proto === null) &&
    !hasForbiddenCoreOwnKeys(val)
  );
}

function hasArrayExtraOwnProps(
  arr: readonly unknown[],
  allowRawMap: boolean,
): boolean {
  if (hasForbiddenCoreOwnKeys(arr) || hasSparseArrayDeep(arr)) {
    return true;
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

function hasDeepDirtyDiffValue(
  val: unknown,
  inConditionContext = false,
  stack = new WeakSet(),
): boolean {
  if (val === null || typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (stack.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    if (hasArrayExtraOwnProps(items, inConditionContext)) {
      return true;
    }
    stack.add(val);
    const dirty = items.some((item) =>
      hasDeepDirtyDiffValue(item, inConditionContext, stack),
    );
    stack.delete(val);
    return dirty;
  }
  if (isSetLike(val)) {
    if (hasDirtyContainer(val)) {
      return true;
    }
    stack.add(val);
    for (const item of Array.from(val)) {
      if (hasDeepDirtyDiffValue(item, inConditionContext, stack)) {
        stack.delete(val);
        return true;
      }
    }
    stack.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    if (hasDirtyContainer(val)) {
      return true;
    }
    stack.add(val);
    for (const [k, v] of Array.from(val)) {
      if (
        typeof k !== "string" ||
        FORBIDDEN_CORE_OWN_KEYS.has(k) ||
        hasDeepDirtyDiffValue(v, inConditionContext, stack)
      ) {
        stack.delete(val);
        return true;
      }
    }
    stack.delete(val);
    return false;
  }
  // Allow clean binary/Date bind payloads inside condition value objects, reject elsewhere
  if (inConditionContext && isCleanBinaryOrDateForDiff(val)) {
    return false;
  }
  if (hasDirtyContainer(val) || !isSafeTopLevelPlainObject(val)) {
    return true;
  }
  stack.add(val);
  for (const [k, v] of Object.entries(val)) {
    const childConditionCtx = inConditionContext || CONDITION_KEYS.has(k);
    if (hasDeepDirtyDiffValue(v, childConditionCtx, stack)) {
      stack.delete(val);
      return true;
    }
  }
  stack.delete(val);
  return false;
}

function defineProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function unwrapSingleStringArrayOrSetFields(
  safe: Record<string, unknown>,
): void {
  for (const field of DIFF_STRING_UNWRAP_FIELDS) {
    const raw = safe[field];
    let items: unknown[] | undefined;
    if (Array.isArray(raw)) {
      items = raw;
    } else if (isSetLike(raw)) {
      items = Array.from(raw);
    }
    if (items?.length === 1 && typeof items[0] === "string") {
      defineProp(safe, field, items[0]);
    }
  }
}

function mapConditionItem(item: unknown): unknown {
  return isMapLike(item) ? Object.fromEntries(Array.from(item)) : item;
}

function normalizeConditionSlot(val: unknown): unknown {
  if (isSetLike(val)) {
    return Array.from(val).map(mapConditionItem);
  }
  if (isMapLike(val)) {
    return Object.fromEntries(Array.from(val));
  }
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    if (items.some((item) => isMapLike(item))) {
      return items.map(mapConditionItem);
    }
  }
  return val;
}

function normalizeConditionContainers(safe: Record<string, unknown>): void {
  if (Object.hasOwn(safe, "conditions")) {
    defineProp(safe, "conditions", normalizeConditionSlot(safe["conditions"]));
  }
  if (Object.hasOwn(safe, "whereClause")) {
    defineProp(safe, "whereClause", normalizeConditionSlot(safe["whereClause"]));
  }
}

function stripLeadingWhereInFilterSlots(safe: Record<string, unknown>): void {
  if (typeof safe["whereClause"] === "string") {
    defineProp(safe, "whereClause", stripLeadingWhereSql(safe["whereClause"]));
  }
  if (typeof safe["conditions"] === "string") {
    const condStr = safe["conditions"];
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(condStr);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON string in conditions is treated as SQL WHERE clause
    }
    if (!parsedIsStructured && condStr.trim().length > 0) {
      defineProp(safe, "conditions", stripLeadingWhereSql(condStr));
    }
  }
}

const DIRTY_PARSED_PATHS = Symbol("dirty-parsed-paths");

function parsePathsInput(rawPaths: unknown): unknown {
  let pathsVal: unknown = rawPaths;
  if (isSetLike(pathsVal)) {
    pathsVal = Array.from(pathsVal);
  }
  if (typeof pathsVal === "string") {
    const trimmed = pathsVal.trim();
    if (trimmed === "") {
      return [];
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          if (hasDeepDirtyDiffValue(parsed)) {
            return DIRTY_PARSED_PATHS;
          }
          return parsed;
        }
        return [trimmed];
      } catch {
        return [trimmed];
      }
    }
    if (trimmed.includes(",")) {
      return splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
    }
    return [trimmed];
  }
  return pathsVal;
}

function resolveDiffPathsField(safe: Record<string, unknown>): boolean {
  if (safe["path1"] !== undefined && safe["path2"] !== undefined) {
    Reflect.deleteProperty(safe, "paths");
    return true;
  }
  if (
    safe["path1"] === undefined &&
    safe["path2"] === undefined &&
    safe["paths"] !== undefined
  ) {
    const parsed = parsePathsInput(safe["paths"]);
    if (parsed === DIRTY_PARSED_PATHS) {
      return false;
    }
    if (Array.isArray(parsed) && parsed.length === 2) {
      defineProp(safe, "path1", parsed[0]);
      defineProp(safe, "path2", parsed[1]);
      Reflect.deleteProperty(safe, "paths");
    } else {
      defineProp(safe, "paths", parsed);
    }
  }
  return true;
}

/**
 * [INTENT] Pre-shift preparation for `sqlite_json_diff`:
 * - Delegates Direct MCP (`isCodeMode = false`) strictly to `preprocessJsonDiffDirectInput`
 * - In Code Mode (`isCodeMode = true`), enforces dirty container, non-plain, Symbol,
 *   cycle, and forbidden-key guards, promotes aliases (preserving blank canonical overrides),
 *   unwraps single-element containers & `[schema, table]` tuples, folds schema+table,
 *   strips leading `WHERE`, normalizes polymorphism, and resolves `paths`.
 */
export function prepareJsonDiffForShift(
  rawVal: unknown,
  isCodeMode = false,
): unknown {
  if (!isCodeMode) {
    return preprocessJsonDiffDirectInput(rawVal);
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (!isSafeTopLevelPlainObject(rawVal) || hasDeepDirtyDiffValue(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawVal)) {
    if (value === undefined) {
      continue;
    }
    if (value === null && DIFF_NULLABLE_KEYS.has(key)) {
      continue;
    }
    defineProp(safe, key, value);
  }

  promoteAliasGroups(safe, JSON_DIFF_ALIAS_GROUPS);

  unwrapSingleStringArrayOrSetFields(safe);

  if (safe["schema"] === undefined) {
    const rawTable = safe["table"];
    const tuple = Array.isArray(rawTable)
      ? rawTable
      : isSetLike(rawTable)
        ? Array.from(rawTable)
        : undefined;
    if (
      tuple?.length === 2 &&
      typeof tuple[0] === "string" &&
      typeof tuple[1] === "string"
    ) {
      defineProp(safe, "schema", tuple[0]);
      defineProp(safe, "table", tuple[1]);
    }
  }

  if (
    typeof safe["schema"] === "string" &&
    safe["schema"].trim() !== "" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, true);
    Reflect.deleteProperty(safe, "schema");
  }

  normalizeConditionContainers(safe);
  stripLeadingWhereInFilterSlots(safe);
  const poly = resolveConditionsPolymorphism(safe);
  if (!isRecord(poly)) {
    return INVALID_JSON_CORE_INPUT;
  }

  stripLeadingWhereInFilterSlots(poly);
  if (typeof poly["conditions"] === "string") {
    mergeConditionStringIntoWhereClause(poly);
  }
  unwrapSingleStringArrayOrSetFields(poly);
  if (!resolveDiffPathsField(poly)) {
    return INVALID_JSON_CORE_INPUT;
  }

  return poly;
}

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_diff`:
 * Delegates Direct MCP (`isCodeMode = false`) strictly to `preprocessJsonDiffDirectInput`,
 * and in Code Mode delegates to `prepareJsonDiffForShift` + scalar coercions.
 */
export function preprocessJsonDiffInput(
  rawVal: unknown,
  isCodeMode = false,
): unknown {
  if (!isCodeMode) {
    return preprocessJsonDiffDirectInput(rawVal);
  }
  const prepared = prepareJsonDiffForShift(rawVal, true);
  if (typeof prepared === "symbol" || !isRecord(prepared)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (prepared["limit"] !== undefined) {
    defineProp(prepared, "limit", coerceDiffInteger(prepared["limit"]));
  }
  if (prepared["offset"] !== undefined) {
    defineProp(prepared, "offset", coerceDiffInteger(prepared["offset"]));
  }
  if (prepared["onlyDifferences"] !== undefined) {
    defineProp(
      prepared,
      "onlyDifferences",
      coerceDiffBoolean(prepared["onlyDifferences"]),
    );
  }

  return prepared;
}
