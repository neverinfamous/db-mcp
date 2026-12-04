/**
 * Filter Alias & Disallowed Value Guards for Core Convenience Preprocessors
 *
 * Cycle-free companion module extracted from `convenience-preprocess.ts`
 * so `resolveFilterAliasesAndSyntax` and `isDisallowedValueObject` stay
 * modular, shallow, and under file/function length limits.
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasForbiddenCoreOwnKeys } from "./queries-direct-preprocess.js";
import {
  hasDirtyConditionPayload,
  isMapLike,
  isSetLike,
} from "./condition-dirty-guards.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  extractSafeMapRecord,
} from "./upsert-and-batch-coercion.js";

/** Sentinel emitted when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_CORE_CONVENIENCE_INPUT = Symbol.for(
  "db-mcp.invalid-core-convenience-input",
);

/** Reject Date, RegExp, TypedArray, ArrayBuffer, Error, class instances, and dirty containers. */
export const isDisallowedValueObject = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Error ||
    ArrayBuffer.isView(val) ||
    isArrayBuffer(val)
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  if (
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object Error]" ||
    tag === "[object SharedArrayBuffer]"
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) || hasForbiddenCoreOwnKeys(val)
    );
  }
  if (isSetLike(val) || isMapLike(val)) {
    return (
      hasExtraContainerProperties(val, false) || hasForbiddenCoreOwnKeys(val)
    );
  }
  if (!isPlainZeroArgObject(val)) {
    return true;
  }
  return hasForbiddenCoreOwnKeys(val);
};

const normalizeCleanFilterValue = (val: unknown): unknown => {
  if (
    isDisallowedValueObject(val) ||
    hasDirtyConditionPayload(val, new WeakSet(), true)
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  const mapped = extractSafeMapRecord(val);
  if (mapped !== undefined) {
    return mapped === INVALID_CORE_UPSERT_BATCH_INPUT
      ? INVALID_CORE_CONVENIENCE_INPUT
      : mapped;
  }
  return val;
};

const normalizeWhereClauseString = (
  target: Record<string, unknown>,
  rawWhere: string,
): void => {
  const trimmedWhere = rawWhere.trim();
  let movedToConditions = false;
  if (
    (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
    (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmedWhere);
      if (Array.isArray(parsed) || isRecord(parsed)) {
        if (target["conditions"] === undefined) {
          target["conditions"] = parsed;
        }
        Reflect.deleteProperty(target, "whereClause");
        movedToConditions = true;
      }
    } catch {
      // Preserve raw SQL string (e.g., bracketed identifier `[col] = 1`)
    }
  }
  if (!movedToConditions && typeof target["whereClause"] === "string") {
    if (/^\s*where\s*$/i.test(target["whereClause"])) {
      target["whereClause"] = "";
    } else if (/^\s*where(?:\s+\S|\s*\()/i.test(target["whereClause"])) {
      target["whereClause"] = target["whereClause"]
        .replace(/^\s*where(?:\s+|(?=\())/i, "")
        .trim();
    }
  }
};

const FILTER_SLOT_KEYS = [
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const cleanAndFoldWhereAliases = (
  target: Record<string, unknown>,
  preserveConflicts = false,
): boolean => {
  for (const key of FILTER_SLOT_KEYS) {
    if (!(key in target)) continue;
    const cleanVal = normalizeCleanFilterValue(target[key]);
    if (cleanVal === INVALID_CORE_CONVENIENCE_INPUT) {
      return false;
    }
    if (cleanVal === null || cleanVal === undefined) {
      Reflect.deleteProperty(target, key);
    } else {
      target[key] = cleanVal;
    }
  }
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in target)) continue;
    const aliasVal = target[condAlias];
    if (target["conditions"] === undefined) {
      target["conditions"] = aliasVal;
      Reflect.deleteProperty(target, condAlias);
    } else if (!preserveConflicts || Object.is(aliasVal, target["conditions"])) {
      Reflect.deleteProperty(target, condAlias);
    }
  }
  if ("where" in target) {
    const whereVal = target["where"];
    if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (target["conditions"] === undefined) {
        target["conditions"] = whereVal;
        Reflect.deleteProperty(target, "where");
      } else if (!preserveConflicts || Object.is(whereVal, target["conditions"])) {
        Reflect.deleteProperty(target, "where");
      }
    } else if (target["whereClause"] === undefined) {
      target["whereClause"] = whereVal;
      Reflect.deleteProperty(target, "where");
    } else if (!preserveConflicts || Object.is(whereVal, target["whereClause"])) {
      Reflect.deleteProperty(target, "where");
    }
  }
  return true;
};

/** Normalize `conditions`, `whereClause`, `where`, `condition`, and `filter` slots on a plain record. */
export const resolveFilterAliasesAndSyntax = (
  target: Record<string, unknown>,
  preserveConflicts = false,
): boolean => {
  if (!cleanAndFoldWhereAliases(target, preserveConflicts)) {
    return false;
  }

  if (typeof target["conditions"] === "string") {
    const condStr = target["conditions"];
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(condStr);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Treat non-JSON conditions strings as raw SQL WHERE clauses
    }
    if (!parsedIsStructured) {
      if (target["whereClause"] === undefined) {
        target["whereClause"] = condStr;
        Reflect.deleteProperty(target, "conditions");
      } else if (!preserveConflicts || Object.is(condStr, target["whereClause"])) {
        Reflect.deleteProperty(target, "conditions");
      }
    }
  }

  if (target["whereClause"] !== undefined) {
    const rawWhere = target["whereClause"];
    if (Array.isArray(rawWhere) || isRecord(rawWhere)) {
      if (target["conditions"] === undefined) {
        target["conditions"] = rawWhere;
        Reflect.deleteProperty(target, "whereClause");
      } else if (!preserveConflicts || Object.is(rawWhere, target["conditions"])) {
        Reflect.deleteProperty(target, "whereClause");
      }
    } else if (typeof rawWhere === "string") {
      normalizeWhereClauseString(target, rawWhere);
    }
  }

  return true;
};
