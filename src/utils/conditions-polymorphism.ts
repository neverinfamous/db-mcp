/**
 * Conditions Polymorphism Normalization
 *
 * Pure helper shared by schema preprocessors and JSON/core tool handlers
 * without creating schema-to-tool ESM circular imports.
 */

import { Buffer } from "node:buffer";
import { isRecord } from "./type-guards.js";
import { hasBalancedParentheses } from "./where-clause-patterns.js";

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
  try {
    const parsed: unknown = JSON.parse(rawCond);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return;
    }
  } catch {
    // Plain SQL expression string flows into whereClause.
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

const TRAILING_COLUMN_OPTIONS_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
  "path",
  "paths",
  "selectPaths",
  "select_paths",
  "selectPath",
  "select_path",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "keys",
  "filterPaths",
  "filter_paths",
  "filters",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
  "pageOffset",
  "page_offset",
  "outputFormat",
  "output_format",
  "targetFormat",
  "target_format",
  "format",
  "mode",
  "sampleSize",
  "sample_size",
  "sample",
  "expectedVersion",
  "expected_version",
  "version",
  "arrayPath",
  "array_path",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "value",
  "newValue",
  "new_value",
  "data",
  "mergeData",
  "merge_data",
  "patch",
  "values",
  "object",
  "json",
  "doc",
  "document",
  "deep",
  "deepMerge",
  "deep_merge",
  "recursive",
  "item",
  "element",
  "sets",
  "set",
  "updates",
  "entries",
]);

const COLUMN_OPTION_KEY_NAMES = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

const WHERE_CONDITION_ONLY_KEYS = new Set([
  "column",
  "col",
  "field",
  "columnName",
  "column_name",
  "operator",
  "op",
  "value",
  "val",
  "values",
  "isExpression",
  "is_expression",
  "rawExpression",
  "raw_expression",
]);

/**
 * Unpack polymorphic `conditions` / `whereClause` records into canonical
 * `{ conditions | whereClause }` shapes and recover trailing option objects
 * accidentally routed into `conditions` during positional normalization.
 */
export function resolveConditionsPolymorphism(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const target: Record<string, unknown> = { ...params };
  if (
    target["column"] === undefined &&
    isRecord(target["conditions"]) &&
    !(
      "operator" in target["conditions"] ||
      "op" in target["conditions"] ||
      "val" in target["conditions"] ||
      ("value" in target["conditions"] &&
        Object.keys(target["conditions"]).every((k) =>
          WHERE_CONDITION_ONLY_KEYS.has(k),
        ))
    )
  ) {
    const condObj = target["conditions"];
    const condKeys = Object.keys(condObj);
    if (
      condKeys.length > 0 &&
      COLUMN_OPTION_KEY_NAMES.some((k) => k in condObj) &&
      condKeys.every((k) => TRAILING_COLUMN_OPTIONS_KEYS.has(k))
    ) {
      delete target["conditions"];
      for (const [k, v] of Object.entries(condObj)) {
        if (
          k === "table" ||
          k === "tableName" ||
          k === "table_name" ||
          k === "name" ||
          k === "tbl"
        ) {
          if (target["table"] === undefined) {
            target[k] = v;
          }
        } else if (target[k] === undefined) {
          target[k] = v;
        }
      }
    }
  }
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
  if (val === null || typeof val !== "object") return false;
  if (val instanceof Set || val instanceof Map) return true;
  const tag = Object.prototype.toString.call(val);
  return tag === "[object Set]" || tag === "[object Map]";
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
  if (target["whereClause"] === null) {
    delete target["whereClause"];
  }
  if (target["conditions"] === null) {
    delete target["conditions"];
  }
  if (target["conditions"] === undefined) {
    if (target["condition"] !== undefined && target["condition"] !== null) {
      target["conditions"] = target["condition"];
      delete target["condition"];
    } else if (target["filter"] !== undefined && target["filter"] !== null) {
      target["conditions"] = target["filter"];
      delete target["filter"];
    }
  }
  if (
    target["whereClause"] === undefined &&
    target["where"] !== undefined &&
    target["where"] !== null
  ) {
    target["whereClause"] = target["where"];
    delete target["where"];
  }

  if (
    target["conditions"] !== undefined &&
    typeof target["conditions"] === "string"
  ) {
    mergeConditionStringIntoWhereClause(target);
  } else if (target["whereClause"] !== undefined) {
    if (
      target["conditions"] === undefined &&
      (Array.isArray(target["whereClause"]) ||
        isRecord(target["whereClause"]) ||
        target["whereClause"] instanceof Set ||
        target["whereClause"] instanceof Map ||
        Object.prototype.toString.call(target["whereClause"]) ===
          "[object Set]" ||
        Object.prototype.toString.call(target["whereClause"]) === "[object Map]")
    ) {
      target["conditions"] = target["whereClause"];
      delete target["whereClause"];
    } else if (
      typeof target["whereClause"] === "string" &&
      target["conditions"] === undefined
    ) {
      const trimmedWhere = target["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            target["conditions"] = parsed;
            delete target["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }

  if (
    target["conditions"] instanceof Set ||
    Object.prototype.toString.call(target["conditions"]) === "[object Set]"
  ) {
    target["conditions"] = Array.from(
      target["conditions"] as Iterable<unknown>,
    );
  }
  if (
    target["conditions"] instanceof Map ||
    Object.prototype.toString.call(target["conditions"]) === "[object Map]"
  ) {
    target["conditions"] = Object.fromEntries(
      target["conditions"] as Iterable<[unknown, unknown]>,
    );
  }

  if (isRecord(target["conditions"])) {
    const cond = target["conditions"];
    if (
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
    ) {
      target["conditions"] = [cond];
    } else {
      const mappedConditions = Object.entries(cond).map(([column, value]) => {
        if (
          isRecord(value) &&
          !isSetOrMap(value) &&
          !isBinaryOrDateValue(value) &&
          ("operator" in value || "op" in value)
        ) {
          const valKeys = Object.keys(value);
          if (
            valKeys.length > 0 &&
            valKeys.every((k) =>
              ["operator", "op", "value", "val", "isExpression"].includes(k),
            )
          ) {
            return {
              column,
              ...value,
            };
          }
        }
        const normalizedVal =
          value instanceof Set ||
          Object.prototype.toString.call(value) === "[object Set]"
            ? Array.from(value as Iterable<unknown>)
            : value;
        return {
          column,
          operator:
            normalizedVal === null
              ? "IS"
              : Array.isArray(normalizedVal)
                ? "IN"
                : "=",
          value: normalizedVal,
        };
      });
      Object.defineProperty(mappedConditions, "_rawConditionMap", {
        value: cond,
        enumerable: false,
        configurable: true,
      });
      target["conditions"] = mappedConditions;
    }
  }
}
