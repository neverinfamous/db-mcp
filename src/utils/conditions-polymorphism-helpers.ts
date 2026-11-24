/**
 * Conditions Polymorphism Normalization Helpers
 *
 * Extracted helpers for `conditions-polymorphism.ts` to keep functions
 * concise, shallow, and free of unsafe type assertions.
 */

import { isRecord } from "./type-guards.js";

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

const TABLE_ALIAS_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
]);

/** Narrow cross-realm `Set` instances without unsafe assertions. */
export function isSetLike(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

/** Narrow cross-realm `Map` instances without unsafe assertions. */
export function isMapLike(val: unknown): val is Map<unknown, unknown> {
  return (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  );
}

/**
 * Recover trailing option objects accidentally routed into `conditions`
 * during positional normalization.
 */
export function unpackTrailingColumnOptions(
  target: Record<string, unknown>,
): void {
  const condObj = target["conditions"];
  if (target["column"] !== undefined || !isRecord(condObj)) {
    return;
  }
  if (
    "operator" in condObj ||
    "op" in condObj ||
    "val" in condObj ||
    ("value" in condObj &&
      Object.keys(condObj).every((k) => WHERE_CONDITION_ONLY_KEYS.has(k)))
  ) {
    return;
  }

  const condKeys = Object.keys(condObj);
  if (
    condKeys.length === 0 ||
    !COLUMN_OPTION_KEY_NAMES.some((k) => k in condObj) ||
    !condKeys.every((k) => TRAILING_COLUMN_OPTIONS_KEYS.has(k))
  ) {
    return;
  }

  delete target["conditions"];
  for (const [k, v] of Object.entries(condObj)) {
    const canCopy = TABLE_ALIAS_KEYS.has(k)
      ? target["table"] === undefined
      : target[k] === undefined;
    if (canCopy) {
      target[k] = v;
    }
  }
}

/** Promote `condition`/`filter` -> `conditions` and `where` -> `whereClause`. */
export function promoteConditionAliases(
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
}

/** Move structured or JSON-encoded `whereClause` values into `conditions`. */
export function resolveWhereClauseValue(
  target: Record<string, unknown>,
): void {
  const whereVal = target["whereClause"];
  if (whereVal === undefined || target["conditions"] !== undefined) {
    return;
  }
  if (
    Array.isArray(whereVal) ||
    isRecord(whereVal) ||
    isSetLike(whereVal) ||
    isMapLike(whereVal)
  ) {
    target["conditions"] = whereVal;
    delete target["whereClause"];
    return;
  }
  if (typeof whereVal !== "string") {
    return;
  }
  const trimmed = whereVal.trim();
  const looksLikeJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!looksLikeJson) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      target["conditions"] = parsed;
      delete target["whereClause"];
    }
  } catch {
    // Leave as SQL whereClause
  }
}

/** Convert a key-value condition map object into normalized `WhereCondition` entries. */
export function normalizeConditionMapObject(
  cond: Record<string, unknown>,
  isBinaryOrDateFn: (val: unknown) => boolean,
): Record<string, unknown>[] {
  const mappedConditions = Object.entries(cond).map(([column, value]) => {
    if (
      isRecord(value) &&
      !isSetLike(value) &&
      !isMapLike(value) &&
      !isBinaryOrDateFn(value) &&
      ("operator" in value || "op" in value)
    ) {
      const valKeys = Object.keys(value);
      if (
        valKeys.length > 0 &&
        valKeys.every((k) =>
          ["operator", "op", "value", "val", "isExpression"].includes(k),
        )
      ) {
        return { column, ...value };
      }
    }
    const normalizedVal = isSetLike(value) ? Array.from(value) : value;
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
  return mappedConditions;
}
