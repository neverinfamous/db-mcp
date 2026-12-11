/**
 * Direct MCP Dirty-Input Guards & Registration Coercers for `sqlite_json_insert`
 * and `sqlite_json_update`.
 *
 * Cycle-free companion module (no imports from `tools/` or `codemode/`).
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

/** Define an own enumerable configurable writable string property safely without prototype side-effects. */
export const defineDirectProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const hasSparseArrayHole = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.hasOwn(arr, i)) {
      return true;
    }
  }
  return false;
};

/** Recursively detect sparse array holes inside Direct MCP payloads. */
export const hasSparseArrayDeep = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (val === null || typeof val !== "object" || seen.has(val)) {
    return false;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (hasSparseArrayHole(items)) {
      return true;
    }
    seen.add(val);
    const bad = items.some((item) => hasSparseArrayDeep(item, seen));
    seen.delete(val);
    return bad;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  seen.add(val);
  let bad = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (hasSparseArrayDeep(val[k], seen)) {
      bad = true;
      break;
    }
  }
  seen.delete(val);
  return bad;
};

/** Direct MCP registration preprocessor converting JSON `null` to `undefined` and shielding Symbols from Zod `"received symbol"` leaks. */
export const directJsonNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : typeof val === "symbol" ? NaN : val;

const shieldArraySymbols = (arr: readonly unknown[]): unknown =>
  arr.some((item) => typeof item === "symbol")
    ? arr.map((item) => (typeof item === "symbol" ? NaN : item))
    : arr;

/** Direct MCP registration preprocessor for array fields (`null` -> `undefined`, shields top-level and item-level Symbols). */
export const directJsonArrayNullToUndefined = (val: unknown): unknown => {
  if (val === null) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return NaN;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return shieldArraySymbols(items);
  }
  return val;
};

/** Direct MCP registration preprocessor for numeric fields (`null` -> `undefined`, `-0` -> `0`, shields Symbols). */
export const directJsonNumberReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return NaN;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/**
 * Direct MCP registration preprocessor for `conditions`.
 * Leaves dirty/container inputs untouched (without emitting a Symbol) so Zod
 * rejects `Set`/`Map`/`Date` cleanly and dirty array payloads reach the handler.
 */
export const coerceDirectJsonConditionsReg = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return NaN;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (items.some((item) => typeof item === "symbol")) {
      return shieldArraySymbols(items);
    }
  }
  if (
    hasDirtyConditionPayload(val, new WeakSet(), false) ||
    hasSparseArrayDeep(val)
  ) {
    return val;
  }
  return normalizeConditions(val);
};

/**
 * Verify `data` / `value` JSON payloads in Direct MCP contain only pure JSON
 * primitives, clean dense arrays, and clean plain zero-arg objects without
 * cycles, Symbols, non-finite numbers, or forbidden prototype keys.
 */
export const isSafeDirectJsonPayload = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (val === null || typeof val === "string" || typeof val === "boolean") {
    return true;
  }
  if (typeof val === "number") {
    return Number.isFinite(val);
  }
  if (
    val === undefined ||
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "bigint" ||
    typeof val !== "object"
  ) {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return false;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (hasExtraContainerProperties(items, true) || hasSparseArrayHole(items)) {
      return false;
    }
    seen.add(val);
    const ok = items.every((item) => isSafeDirectJsonPayload(item, seen));
    seen.delete(val);
    return ok;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  seen.add(val);
  let ok = true;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    const child = val[k];
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      (child !== undefined && !isSafeDirectJsonPayload(child, seen))
    ) {
      ok = false;
      break;
    }
  }
  seen.delete(val);
  return ok;
};

/**
 * Verify Direct MCP `otherColumns` is a clean plain zero-arg record whose cell
 * values are safe SQLite bind values without cycles, dirty containers, or forbidden keys.
 */
export const isSafeDirectOtherColumns = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return false;
  }
  seen.add(val);
  let ok = true;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    const child = val[k];
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      hasDirtyCoreDirectValue(child, seen, true) ||
      hasSparseArrayDeep(child, new WeakSet())
    ) {
      ok = false;
      break;
    }
  }
  seen.delete(val);
  return ok;
};

/** Extract a safe top-level plain record for Direct MCP, omitting `null` on nullable keys. */
export const extractTopLevelDirectRecord = (
  rawVal: unknown,
  nullableKeys: ReadonlySet<string>,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const k in rawVal) {
    if (!Object.hasOwn(rawVal, k)) continue;
    const v = rawVal[k];
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (v === undefined) {
      continue;
    }
    if (v === null && nullableKeys.has(k)) {
      continue;
    }
    defineDirectProp(clean, k, v);
  }
  return clean;
};

/** Promote the first defined alias only when the canonical key is absent/undefined (preserving blank canonical overrides). */
export const promoteAliasGroupCanonicalWins = (
  target: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  const hasCanonical =
    Object.hasOwn(target, canonical) &&
    target[canonical] !== undefined;

  if (!hasCanonical) {
    for (const alias of aliases) {
      if (alias === canonical) {
        continue;
      }
      if (
        Object.hasOwn(target, alias) &&
        target[alias] !== undefined
      ) {
        defineDirectProp(target, canonical, target[alias]);
        break;
      }
    }
  }

  for (const alias of aliases) {
    if (alias !== canonical) {
      Reflect.deleteProperty(target, alias);
    }
  }
};

/** Strip a leading SQL `WHERE` keyword from `whereClause` strings. */
export const stripLeadingWhereSql = (clause: string): string => {
  if (/^\s*where\s*$/i.test(clause)) {
    return "";
  }
  if (/^\s*where(?:\s+\S|\s*\()/i.test(clause)) {
    return clause.replace(/^\s*where(?:\s+|(?=\())/i, "").trim();
  }
  return clause;
};

/** Fold non-blank `schema` into non-blank `table` literally (`allowSwappedMainTemp = false`). */
export const foldDirectSchemaIntoTable = (
  target: Record<string, unknown>,
): void => {
  if (
    typeof target["schema"] === "string" &&
    target["schema"].trim().length > 0 &&
    typeof target["table"] === "string" &&
    target["table"].trim().length > 0
  ) {
    applySchemaToTable(target, false);
    Reflect.deleteProperty(target, "schema");
  }
};

/** Reject dirty/cyclic/non-plain values across scalar fields and any remaining unknown keys. */
export const validateDirectScalarAndUnknownKeys = (
  target: Record<string, unknown>,
  scalarKeys: readonly string[],
  canonicalKeys: ReadonlySet<string>,
): boolean => {
  const seen = new WeakSet();
  seen.add(target);
  for (const key of scalarKeys) {
    if (!Object.hasOwn(target, key)) {
      continue;
    }
    const val = target[key];
    if (
      hasDirtyCoreDirectValue(val, seen, false) ||
      hasSparseArrayDeep(val, new WeakSet())
    ) {
      return false;
    }
  }
  for (const k in target) {
    if (!Object.hasOwn(target, k)) continue;
    if (canonicalKeys.has(k)) {
      continue;
    }
    const v = target[k];
    if (
      hasDirtyCoreDirectValue(v, seen, false) ||
      hasSparseArrayDeep(v, new WeakSet())
    ) {
      return false;
    }
  }
  return true;
};
