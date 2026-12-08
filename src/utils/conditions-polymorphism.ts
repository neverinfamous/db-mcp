/**
 * Conditions Polymorphism Normalization
 *
 * Pure helper shared by schema preprocessors and JSON/core tool handlers
 * without creating schema-to-tool ESM circular imports.
 */

import { Buffer } from "node:buffer";
import {
  hasDirtyObjectContainer,
  isDirtyMapContainer,
  isDirtySetContainer,
  isRecord,
} from "./type-guards.js";
import { hasBalancedParentheses } from "./where-clause-patterns.js";
import {
  isSetLike,
  isMapLike,
  unpackTrailingColumnOptions,
  promoteConditionAliases,
  resolveWhereClauseValue,
  normalizeConditionMapObject,
} from "./conditions-polymorphism-helpers.js";

const stripLeadingWhere = (clause: string): string =>
  /^\s*where(?:\s+\S|\s*\()/i.test(clause)
    ? clause.replace(/^\s*where(?:\s+|(?=\())/i, "")
    : clause;

/**
 * [INTENT] If `target.conditions` is a raw SQL WHERE string (not JSON array/object),
 * move or safely combine it with any existing `target.whereClause` without silently
 * dropping unsafe, blank, or unbalanced clauses.
 */
export function mergeConditionStringIntoWhereClause(
  target: Record<string, unknown>,
): void {
  const rawCond = target["conditions"];
  if (typeof rawCond !== "string") {
    return;
  }
  const trimmed = rawCond.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) || isRecord(parsed)) {
        return;
      }
    } catch {
      // Plain SQL expression string flows into whereClause.
    }
  }

  const existingWhere = target["whereClause"];
  if (rawCond.trim().length === 0) {
    if (existingWhere === undefined || existingWhere === null) {
      target["whereClause"] = rawCond;
      Reflect.deleteProperty(target, "conditions");
    }
    return;
  }

  if (existingWhere === undefined || existingWhere === null) {
    target["whereClause"] = rawCond;
    Reflect.deleteProperty(target, "conditions");
    return;
  }

  if (typeof existingWhere === "string" && existingWhere.trim().length > 0) {
    const left = stripLeadingWhere(existingWhere);
    const right = stripLeadingWhere(rawCond);
    if (!hasBalancedParentheses(left)) {
      Reflect.deleteProperty(target, "conditions");
    } else if (!hasBalancedParentheses(right)) {
      target["whereClause"] = rawCond;
      Reflect.deleteProperty(target, "conditions");
    } else {
      target["whereClause"] = `(${left}) AND (${right})`;
      Reflect.deleteProperty(target, "conditions");
    }
    return;
  }

  // Preserve non-empty/invalid existing `whereClause` (e.g. blank string) for Zod validation.
  Reflect.deleteProperty(target, "conditions");
}

/**
 * Unpack polymorphic `conditions` / `whereClause` records into canonical
 * `{ conditions | whereClause }` shapes and recover trailing option objects
 * accidentally routed into `conditions` during positional normalization.
 */
export function resolveConditionsPolymorphism(params: unknown): unknown {
  if (!isRecord(params) || hasDirtyObjectContainer(params)) return params;
  const target: Record<string, unknown> = { ...params };
  unpackTrailingColumnOptions(target);

  if (target["whereClause"] === null) {
    delete target["whereClause"];
  }
  if (target["conditions"] === null) {
    delete target["conditions"];
  }
  if (typeof target["conditions"] === "string") {
    mergeConditionStringIntoWhereClause(target);
  } else if (
    target["conditions"] === undefined &&
    target["whereClause"] !== undefined &&
    (Array.isArray(target["whereClause"]) || isRecord(target["whereClause"]))
  ) {
    target["conditions"] = target["whereClause"];
    delete target["whereClause"];
  }
  return target;
}

/** True when `val` is a `Set` or `Map` (including cross-realm instances). */
export function isSetOrMap(val: unknown): boolean {
  return isSetLike(val) || isMapLike(val);
}

/** True when `val` is a binary buffer/view, `Date`, `RegExp`, `Set`, or `Map`. */
export function isBinaryOrDateValue(val: unknown): boolean {
  if (val === null || typeof val !== "object") return false;
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    ArrayBuffer.isView(val) ||
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Set ||
    val instanceof Map
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]" ||
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object Set]" ||
    tag === "[object Map]" ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  );
}

/**
 * Handle polymorphism for conditions vs whereClause:
 * - Resolve condition/filter -> conditions and where -> whereClause
 * - If conditions is a raw SQL string (not a JSON array or object), map to whereClause
 * - If whereClause is an array or object of conditions, map to conditions
 */
export function applyConditionPolymorphism(
  target: Record<string, unknown>,
): void {
  promoteConditionAliases(target);

  if (typeof target["conditions"] === "string") {
    mergeConditionStringIntoWhereClause(target);
  } else {
    resolveWhereClauseValue(target);
  }

  if (
    isSetLike(target["conditions"]) &&
    !isDirtySetContainer(target["conditions"])
  ) {
    target["conditions"] = Array.from(target["conditions"]);
  }
  if (
    isMapLike(target["conditions"]) &&
    !isDirtyMapContainer(target["conditions"])
  ) {
    target["conditions"] = Object.fromEntries(target["conditions"]);
  }

  if (isRecord(target["conditions"])) {
    const cond = target["conditions"];
    if (
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
    ) {
      target["conditions"] = [cond];
    } else {
      target["conditions"] = normalizeConditionMapObject(
        cond,
        isBinaryOrDateValue,
      );
    }
  }
}
