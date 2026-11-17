/**
 * JSON Diff Preprocessing Helpers
 *
 * Implements clean tuple/Map unwrapping, dirty-container & own-`__proto__` guards,
 * alias promotion, single-element container unwrapping, `paths` resolution,
 * schema+table folding, and condition polymorphism normalization for `sqlite_json_diff`.
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { preprocessTableParams } from "../../tools/core/convenience-schemas.js";
import {
  resolveConditionsPolymorphism,
  unwrapJsonTupleOrMapParams,
} from "../../tools/json-operations/helpers.js";
import { promoteAliasGroups } from "./admin-collection-coercers.js";
import { unwrapCleanJsonTupleOrMap } from "./array-append-preprocess.js";
import { splitTopLevelCommaPaths } from "./core.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { hasDirtyContainer } from "./validate-extract-preprocess.js";
import {
  JSON_DIFF_ALIAS_GROUPS,
  coerceDiffBoolean,
  coerceDiffInteger,
} from "./diff-aliases.js";

const DIFF_NULLABLE_FIELDS = [
  "table",
  "schema",
  "column",
  "path1",
  "path2",
  "paths",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "onlyDifferences",
] as const;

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

function isSetLike(val: unknown): val is Iterable<unknown> {
  if (val === null || typeof val !== "object") {
    return false;
  }
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

function isMapLike(val: unknown): val is Iterable<[unknown, unknown]> {
  if (val === null || typeof val !== "object") {
    return false;
  }
  return (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  );
}

function isSafeTopLevelPlainObject(
  val: unknown,
): val is Record<string, unknown> {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (Array.isArray(val) || isSetLike(val) || isMapLike(val)) {
    return false;
  }
  if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
    return false;
  }
  if (isDisallowedValueObject(val) || !isRecord(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(val, "__proto__") ||
    Object.getOwnPropertyNames(val).includes("__proto__")
  ) {
    return false;
  }
  return true;
}

function hasDirtyObjectMeta(obj: object): boolean {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    return true;
  }
  return (
    Object.prototype.hasOwnProperty.call(obj, "__proto__") ||
    Object.getOwnPropertyNames(obj).includes("__proto__")
  );
}

function hasArrayExtraOwnProps(
  arr: readonly unknown[],
  allowRawMap: boolean,
): boolean {
  if (hasDirtyObjectMeta(arr)) {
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
    return false;
  }
  if (stack.has(val)) {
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
    if (hasDirtyContainer(val) || hasDirtyObjectMeta(val)) {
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
    if (hasDirtyContainer(val) || hasDirtyObjectMeta(val)) {
      return true;
    }
    stack.add(val);
    for (const [k, v] of Array.from(val)) {
      if (
        hasDeepDirtyDiffValue(k, inConditionContext, stack) ||
        hasDeepDirtyDiffValue(v, inConditionContext, stack)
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
  // Allow binary/Date bind payloads inside condition value objects, reject elsewhere
  if (
    inConditionContext &&
    (ArrayBuffer.isView(val) || isArrayBuffer(val) || val instanceof Date)
  ) {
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

/**
 * Registration-layer coercer for `paths` / `path` aliases: strips `null` to
 * `undefined` and normalizes clean `Set`/`Array` collections so invalid lengths
 * reach the handler for structured `VALIDATION_ERROR` formatting.
 */
export function coerceDiffPathsReg(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isSetLike(val) && !hasDirtyContainer(val) && !hasDirtyObjectMeta(val)) {
    return Array.from(val);
  }
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    if (!hasArrayExtraOwnProps(items, false)) {
      return [...items];
    }
  }
  return val;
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

function normalizeConditionContainers(safe: Record<string, unknown>): void {
  if (isSetLike(safe["conditions"])) {
    defineProp(safe, "conditions", Array.from(safe["conditions"]));
  } else if (isMapLike(safe["conditions"])) {
    defineProp(safe, "conditions", [
      Object.fromEntries(Array.from(safe["conditions"])),
    ]);
  }

  if (isSetLike(safe["whereClause"])) {
    defineProp(safe, "whereClause", Array.from(safe["whereClause"]));
  } else if (isMapLike(safe["whereClause"])) {
    defineProp(
      safe,
      "whereClause",
      Object.fromEntries(Array.from(safe["whereClause"])),
    );
  }
}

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
        if (Array.isArray(parsed) && !hasDeepDirtyDiffValue(parsed)) {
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

function resolveDiffPathsField(safe: Record<string, unknown>): void {
  if (safe["path1"] !== undefined && safe["path2"] !== undefined) {
    Reflect.deleteProperty(safe, "paths");
    return;
  }
  if (
    safe["path1"] === undefined &&
    safe["path2"] === undefined &&
    safe["paths"] !== undefined
  ) {
    const parsed = parsePathsInput(safe["paths"]);
    if (Array.isArray(parsed) && parsed.length === 2) {
      defineProp(safe, "path1", parsed[0]);
      defineProp(safe, "path2", parsed[1]);
      Reflect.deleteProperty(safe, "paths");
    } else {
      defineProp(safe, "paths", parsed);
    }
  }
}

/**
 * [INTENT] Pre-shift preparation for `sqlite_json_diff`:
 * - Unwraps clean positional Array/Set tuples and Maps (`unwrapCleanJsonTupleOrMap`)
 * - Rejects dirty containers, non-plain objects, Symbols, and own `__proto__`
 * - Promotes all canonical + snake_case aliases and strips `null`s
 * - Unwraps clean 1-element `Array`/`Set` string fields
 * - Folds non-blank `schema` + `table` identically to `preprocessTableParams`
 * - Applies condition/whereClause polymorphism and resolves `paths` into `path1`/`path2`
 */
export function prepareJsonDiffForShift(rawVal: unknown): unknown {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  const unwrapped = unwrapCleanJsonTupleOrMap(
    rawVal,
    "diff",
    unwrapJsonTupleOrMapParams,
  );
  if (unwrapped === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isSafeTopLevelPlainObject(unwrapped) || hasDeepDirtyDiffValue(unwrapped)) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(unwrapped)) {
    defineProp(safe, key, value);
  }

  promoteAliasGroups(safe, JSON_DIFF_ALIAS_GROUPS);

  for (const field of DIFF_NULLABLE_FIELDS) {
    if (safe[field] === null || safe[field] === undefined) {
      Reflect.deleteProperty(safe, field);
    }
  }

  unwrapSingleStringArrayOrSetFields(safe);

  const rawTable = safe["table"];
  const hasTwoPartTupleTable =
    (Array.isArray(rawTable) && rawTable.length === 2) ||
    (isSetLike(rawTable) && Array.from(rawTable).length === 2);
  if (
    (typeof safe["schema"] === "string" &&
      safe["schema"].trim() !== "" &&
      typeof rawTable === "string" &&
      rawTable.trim() !== "") ||
    (safe["schema"] === undefined && hasTwoPartTupleTable)
  ) {
    const folded = preprocessTableParams(safe);
    if (isRecord(folded) && typeof folded["table"] === "string") {
      defineProp(safe, "table", folded["table"]);
      Reflect.deleteProperty(safe, "schema");
    }
  }

  normalizeConditionContainers(safe);
  const poly = resolveConditionsPolymorphism(safe);
  if (!isRecord(poly)) {
    return INVALID_JSON_CORE_INPUT;
  }

  unwrapSingleStringArrayOrSetFields(poly);
  resolveDiffPathsField(poly);

  return poly;
}

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_diff`:
 * Delegates structural normalization to `prepareJsonDiffForShift`, then
 * coerces `limit`, `offset`, and `onlyDifferences`.
 */
export function preprocessJsonDiffInput(rawVal: unknown): unknown {
  const prepared = prepareJsonDiffForShift(rawVal);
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
