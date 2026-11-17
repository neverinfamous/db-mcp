/**
 * JSON Diff Preprocessing Helpers
 *
 * Implements dirty-container & own-`__proto__` guards, alias promotion,
 * single-element container unwrapping, `paths` resolution, schema+table folding,
 * Code Mode gating, and condition polymorphism normalization for `sqlite_json_diff`.
 */

import { resolveConditionsPolymorphism } from "../../../../utils/conditions-polymorphism.js";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { promoteAliasGroups } from "./admin-collection-coercers.js";
import { splitTopLevelCommaPaths } from "./core.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { hasDirtyContainer } from "./validate-extract-preprocess.js";
import { isMapLike, isSetLike } from "./validate-merge-preprocess.js";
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

function hasDirtyObjectMeta(obj: object): boolean {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    return true;
  }
  return (
    Object.prototype.hasOwnProperty.call(obj, "__proto__") ||
    Object.getOwnPropertyNames(obj).includes("__proto__")
  );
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
    (proto === Object.prototype || proto === null) && !hasDirtyObjectMeta(val)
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
    return typeof val === "symbol" || typeof val === "function";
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
        typeof k !== "string" ||
        k === "__proto__" ||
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

function hasDisallowedDirectConditionContainer(val: unknown): boolean {
  if (isMapLike(val) || isSetLike(val)) {
    return true;
  }
  return Array.isArray(val) && val.some((item) => isMapLike(item));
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

function applyDirectConditionStringPolymorphism(
  safe: Record<string, unknown>,
): Record<string, unknown> {
  const target: Record<string, unknown> = { ...safe };
  if (typeof target["conditions"] === "string") {
    try {
      const parsed: unknown = JSON.parse(target["conditions"]);
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        defineProp(target, "whereClause", target["conditions"]);
        Reflect.deleteProperty(target, "conditions");
      }
    } catch {
      defineProp(target, "whereClause", target["conditions"]);
      Reflect.deleteProperty(target, "conditions");
    }
  } else if (
    target["whereClause"] !== undefined &&
    (Array.isArray(target["whereClause"]) || isRecord(target["whereClause"]))
  ) {
    defineProp(target, "conditions", target["whereClause"]);
    Reflect.deleteProperty(target, "whereClause");
  }
  return target;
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
 * - Rejects dirty containers, non-plain objects, Symbols, and own `__proto__`
 * - Promotes all canonical + snake_case aliases and strips `null`s
 * - Unwraps clean 1-element `Array`/`Set` string fields
 * - Gates `[schema, table]` unpacking, `main`/`temp` swaps, and Map/Set condition containers behind `isCodeMode === true`
 * - Folds non-blank `schema` + `table` via `applySchemaToTable`
 * - Applies condition/whereClause polymorphism and resolves `paths` into `path1`/`path2`
 */
export function prepareJsonDiffForShift(
  rawVal: unknown,
  isCodeMode = false,
): unknown {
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
    defineProp(safe, key, value);
  }

  promoteAliasGroups(safe, JSON_DIFF_ALIAS_GROUPS);

  for (const field of DIFF_NULLABLE_FIELDS) {
    if (safe[field] === null || safe[field] === undefined) {
      Reflect.deleteProperty(safe, field);
    }
  }

  unwrapSingleStringArrayOrSetFields(safe);

  if (!isCodeMode) {
    for (const condKey of ["conditions", "whereClause"] as const) {
      if (
        Object.hasOwn(safe, condKey) &&
        hasDisallowedDirectConditionContainer(safe[condKey])
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
  } else if (safe["schema"] === undefined) {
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
    applySchemaToTable(safe, isCodeMode);
    Reflect.deleteProperty(safe, "schema");
  }

  if (isCodeMode) {
    normalizeConditionContainers(safe);
  }
  const poly = isCodeMode
    ? resolveConditionsPolymorphism(safe)
    : applyDirectConditionStringPolymorphism(safe);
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
export function preprocessJsonDiffInput(
  rawVal: unknown,
  isCodeMode = false,
): unknown {
  const prepared = prepareJsonDiffForShift(rawVal, isCodeMode);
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
