/**
 * Conditions Polymorphism Normalization
 *
 * Pure helper shared by schema preprocessors and JSON/core tool handlers
 * without creating schema-to-tool ESM circular imports.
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
    try {
      const parsed = JSON.parse(target["conditions"]) as unknown;
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        target["whereClause"] = target["conditions"];
        delete target["conditions"];
      }
    } catch {
      target["whereClause"] = target["conditions"];
      delete target["conditions"];
    }
  } else if (
    target["whereClause"] !== undefined &&
    (Array.isArray(target["whereClause"]) || isRecord(target["whereClause"]))
  ) {
    target["conditions"] = target["whereClause"];
    delete target["whereClause"];
  }
  return target;
}
