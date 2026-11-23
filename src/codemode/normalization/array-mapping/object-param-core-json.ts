/**
 * db-mcp - Array Mapping Object Parameter Guards: Core and JSON
 *
 * Extracted from normalizeArgs positional array mapping (L24985–25044,
 * L25061–25132, L25185–25443).
 */

import { isRecord } from "../../../utils/type-guards.js";

export function shouldBreakCoreJsonObjectParam(
  key: string,
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  result: Record<string, unknown>,
): boolean {
  if (key === "filterPaths") {
    const argKeys = Object.keys(arg);
    const jsonQueryOptionKeys = new Set([
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "name",
      "tbl",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
      "filterPaths",
      "filter_paths",
      "filters",
      "selectPaths",
      "select_paths",
      "selectPath",
      "select_path",
      "paths",
      "path",
      "jsonPath",
      "json_path",
      "jsonPaths",
      "json_paths",
      "keys",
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
    ]);
    if (
      argKeys.length > 0 &&
      argKeys.every((k) => jsonQueryOptionKeys.has(k))
    ) {
      return true; // It contains tool options rather than filterPaths map
    }
  }
  if (
    key === "data" &&
    (methodName === "conditionalUpdate" ||
      scopedKey === "core.conditionalUpdate" ||
      methodName === "upsert" ||
      scopedKey === "core.upsert")
  ) {
    if (
      ("data" in arg ||
        "values" in arg ||
        "row" in arg ||
        "record" in arg ||
        "item" in arg ||
        "set" in arg ||
        "updates" in arg) &&
      ("conditions" in arg ||
        "condition" in arg ||
        "filter" in arg ||
        "where" in arg ||
        "whereClause" in arg ||
        "expectedVersion" in arg ||
        "expected_version" in arg ||
        "version" in arg ||
        "conflictColumns" in arg ||
        "conflict_columns" in arg ||
        "conflictColumn" in arg ||
        "conflict_column" in arg ||
        "onConflict" in arg ||
        "on_conflict" in arg ||
        "updateColumns" in arg ||
        "update_columns" in arg ||
        "updateColumn" in arg ||
        "update_column" in arg ||
        "returning" in arg ||
        "rowId" in arg ||
        "row_id" in arg ||
        "table" in arg ||
        "tableName" in arg ||
        "table_name" in arg ||
        "tbl" in arg ||
        "schema" in arg ||
        "database" in arg ||
        "db" in arg ||
        "alias" in arg)
    ) {
      return true; // It contains tool options rather than update data
    }
  }
  if (
    key === "rows" &&
    (methodName === "batchInsert" || scopedKey === "core.batchInsert")
  ) {
    const hasRowsArrayKey = [
      "rows",
      "data",
      "values",
      "items",
      "records",
    ].some((k) => {
      if (!(k in arg)) return false;
      const v: unknown = Reflect.get(arg, k);
      return (
        Array.isArray(v) ||
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      );
    });
    const hasBatchOptKey =
      "onConflict" in arg ||
      "on_conflict" in arg ||
      "conflictAction" in arg ||
      "conflict_action" in arg ||
      "returning" in arg ||
      "rows" in arg ||
      "items" in arg ||
      "records" in arg;
    if (hasRowsArrayKey || hasBatchOptKey) {
      return true; // It contains tool options rather than a single row object
    }
  }
  if (
    key === "data" &&
    (methodName === "insert" ||
      methodName === "add" ||
      scopedKey === "json.insert" ||
      scopedKey === "json.add")
  ) {
    if (
      ("data" in arg ||
        "value" in arg ||
        "json" in arg ||
        "doc" in arg ||
        "document" in arg) &&
      ("otherColumns" in arg ||
        "other_columns" in arg ||
        "additionalColumns" in arg ||
        "additional_columns" in arg ||
        "extraColumns" in arg ||
        "extra_columns" in arg)
    ) {
      return true; // It contains tool options rather than insert JSON data
    }
  }
  if (key === "otherColumns") {
    if (
      "otherColumns" in arg ||
      "other_columns" in arg ||
      "additionalColumns" in arg ||
      "additional_columns" in arg ||
      "extraColumns" in arg ||
      "extra_columns" in arg
    ) {
      return true; // It wraps otherColumns in a tool options object
    }
  }
  if (key === "mergeData") {
    const allowedMergeOptionKeys = new Set([
      "mergeData",
      "merge_data",
      "data",
      "patch",
      "value",
      "values",
      "object",
      "json",
      "doc",
      "document",
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "deep",
      "deepMerge",
      "deep_merge",
      "recursive",
      "expectedVersion",
      "expected_version",
      "version",
    ]);
    const argKeys = Object.keys(arg);
    const allKeysAreOptionKeys =
      argKeys.length > 0 &&
      argKeys.every((k) => allowedMergeOptionKeys.has(k));
    const hasExplicitMergeDataKey =
      "mergeData" in arg || "merge_data" in arg || "patch" in arg;
    const mergeDataCandidateKeys = [
      "mergeData",
      "merge_data",
      "patch",
      "data",
      "value",
      "values",
      "object",
      "json",
      "doc",
      "document",
    ];
    const hasValidMergeDataValue = mergeDataCandidateKeys.some((k) => {
      if (!(k in arg)) return false;
      if (k === "mergeData" || k === "merge_data") return true;
      const v: unknown = Reflect.get(arg, k);
      return (
        isRecord(v) ||
        v instanceof Map ||
        Object.prototype.toString.call(v) === "[object Map]" ||
        (typeof v === "string" &&
          v.trim().startsWith("{") &&
          v.trim().endsWith("}"))
      );
    });
    const deepOptionKeys = ["deep", "deepMerge", "deep_merge", "recursive"];
    const versionOptionKeys = [
      "expectedVersion",
      "expected_version",
      "version",
    ];
    const condOptionKeys = [
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
    ];
    const hasOptionKey =
      deepOptionKeys.some((k) => k in arg) ||
      versionOptionKeys.some((k) => k in arg) ||
      condOptionKeys.some((k) => k in arg);
    const optionsLookValid =
      hasExplicitMergeDataKey ||
      (deepOptionKeys.every((k) => {
        if (!(k in arg)) return true;
        const v: unknown = Reflect.get(arg, k);
        return (
          typeof v === "boolean" ||
          (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim()))
        );
      }) &&
        versionOptionKeys.every((k) => {
          if (!(k in arg)) return true;
          const v: unknown = Reflect.get(arg, k);
          return (
            typeof v === "number" ||
            (typeof v === "string" && /^\s*-?\d+\s*$/.test(v))
          );
        }) &&
        ["filter", "condition", "where"].every((k) => {
          if (!(k in arg)) return true;
          const v: unknown = Reflect.get(arg, k);
          if (typeof v === "string") {
            const trimmed = v.trim();
            return (
              /[=<>!()\s]/.test(trimmed) ||
              trimmed.startsWith("{") ||
              trimmed.startsWith("[")
            );
          }
          return Array.isArray(v) || isRecord(v);
        }));
    if (
      allKeysAreOptionKeys &&
      hasValidMergeDataValue &&
      hasOptionKey &&
      optionsLookValid
    ) {
      return true; // It contains tool options rather than mergeData itself
    }
  }
  if (key === "value") {
    if (
      (scopedKey === undefined || scopedKey.startsWith("admin.")) &&
      (methodName === "pragmaSettings" ||
        methodName === "pragma" ||
        scopedKey === "admin.pragmaSettings" ||
        scopedKey === "admin.pragma")
    ) {
      const pragmaOptionKeys = new Set([
        "pragma",
        "name",
        "setting",
        "value",
        "newValue",
        "new_value",
        "val",
        "schema",
        "database",
        "db",
        "alias",
      ]);
      const argKeys = Object.keys(arg);
      if (
        argKeys.length === 0 ||
        argKeys.every((k) => pragmaOptionKeys.has(k))
      ) {
        return true;
      }
    }
    const hasPathAlready = result["path"] !== undefined;
    const allowedValueOptionKeys = new Set([
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
      "value",
      "newValue",
      "new_value",
      "data",
      "item",
      "element",
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "expectedVersion",
      "expected_version",
      "version",
      "schema",
      "database",
      "db",
      "alias",
      ...(hasPathAlready
        ? []
        : [
            "sets",
            "updates",
            "entries",
            "path",
            "jsonPath",
            "arrayPath",
            "targetPath",
            "objectPath",
            "paths",
          ]),
    ]);
    const argKeys = Object.keys(arg);
    const allKeysAreOptionKeys =
      argKeys.length > 0 &&
      argKeys.every((k) => allowedValueOptionKeys.has(k));
    if (
      allKeysAreOptionKeys &&
      ((!hasPathAlready && "sets" in arg && Array.isArray(arg["sets"])) ||
        (("value" in arg ||
          "newValue" in arg ||
          "new_value" in arg ||
          "data" in arg ||
          "item" in arg ||
          "element" in arg) &&
          ("conditions" in arg ||
            "condition" in arg ||
            "filter" in arg ||
            "where" in arg ||
            "whereClause" in arg ||
            "where_clause" in arg ||
            "expectedVersion" in arg ||
            "expected_version" in arg ||
            "version" in arg ||
            "schema" in arg ||
            "database" in arg ||
            "db" in arg ||
            "alias" in arg ||
            (!hasPathAlready &&
              ("path" in arg ||
                "jsonPath" in arg ||
                "arrayPath" in arg ||
                "targetPath" in arg ||
                "objectPath" in arg ||
                "paths" in arg)))))
    ) {
      return true; // It contains tool options rather than the JSON value itself
    }
  }
  return false;
}
