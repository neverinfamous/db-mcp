/**
 * db-mcp - Array Mapping Object Parameter Guards: Core and JSON
 *
 * Extracted from normalizeArgs positional array mapping (L24985–25044,
 * L25061–25132, L25185–25443).
 */

import { isRecord } from "../../../utils/type-guards.js";

const JSON_QUERY_OPTION_KEYS = new Set([
  "schema", "database", "db", "alias", "table", "tableName", "table_name",
  "name", "tbl", "column", "columnName", "column_name", "col", "field",
  "jsonColumn", "json_column", "dataColumn", "data_column",
  "filterPaths", "filter_paths", "filters", "selectPaths", "select_paths",
  "selectPath", "select_path", "paths", "path", "jsonPath", "json_path",
  "jsonPaths", "json_paths", "keys", "conditions", "condition", "filter",
  "where", "whereClause", "where_clause", "limit", "maxResults", "max_results",
  "maxRows", "max_rows", "topK", "top_k", "offset", "skip",
  "pageOffset", "page_offset",
]);

const ALLOWED_MERGE_OPTION_KEYS = new Set([
  "mergeData", "merge_data", "data", "patch", "value", "values", "object",
  "json", "doc", "document", "conditions", "condition", "filter", "where",
  "whereClause", "where_clause", "deep", "deepMerge", "deep_merge",
  "recursive", "expectedVersion", "expected_version", "version",
]);

const MERGE_DATA_CANDIDATE_KEYS = [
  "mergeData", "merge_data", "patch", "data", "value", "values",
  "object", "json", "doc", "document",
] as const;

const DEEP_OPTION_KEYS = ["deep", "deepMerge", "deep_merge", "recursive"] as const;
const VERSION_OPTION_KEYS = ["expectedVersion", "expected_version", "version"] as const;
const COND_OPTION_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause", "where_clause",
] as const;

const PRAGMA_OPTION_KEYS = new Set([
  "pragma", "name", "setting", "value", "newValue", "new_value", "val",
  "schema", "database", "db", "alias",
]);

function isConditionalUpdateOrUpsertOptions(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  if (
    methodName !== "conditionalUpdate" &&
    scopedKey !== "core.conditionalUpdate" &&
    methodName !== "upsert" &&
    scopedKey !== "core.upsert"
  ) {
    return false;
  }
  const hasDataKey =
    "data" in arg || "values" in arg || "row" in arg ||
    "record" in arg || "item" in arg || "set" in arg || "updates" in arg;
  const hasUpdateOptKey =
    "conditions" in arg || "condition" in arg || "filter" in arg ||
    "where" in arg || "whereClause" in arg || "expectedVersion" in arg ||
    "expected_version" in arg || "version" in arg || "conflictColumns" in arg ||
    "conflict_columns" in arg || "conflictColumn" in arg ||
    "conflict_column" in arg || "onConflict" in arg || "on_conflict" in arg ||
    "updateColumns" in arg || "update_columns" in arg ||
    "updateColumn" in arg || "update_column" in arg || "returning" in arg ||
    "rowId" in arg || "row_id" in arg || "table" in arg || "tableName" in arg ||
    "table_name" in arg || "tbl" in arg || "schema" in arg ||
    "database" in arg || "db" in arg || "alias" in arg;
  return hasDataKey && hasUpdateOptKey;
}

function isBatchInsertOptions(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  if (methodName !== "batchInsert" && scopedKey !== "core.batchInsert") {
    return false;
  }
  const hasRowsArrayKey = ["rows", "data", "values", "items", "records"].some(
    (k) => {
      if (!(k in arg)) return false;
      const v: unknown = Reflect.get(arg, k);
      return (
        Array.isArray(v) ||
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      );
    },
  );
  const hasBatchOptKey =
    "onConflict" in arg || "on_conflict" in arg || "conflictAction" in arg ||
    "conflict_action" in arg || "returning" in arg || "rows" in arg ||
    "items" in arg || "records" in arg;
  return hasRowsArrayKey || hasBatchOptKey;
}

function isJsonInsertOptions(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  if (
    methodName !== "insert" && methodName !== "add" &&
    scopedKey !== "json.insert" && scopedKey !== "json.add"
  ) {
    return false;
  }
  const hasJsonDocKey =
    "data" in arg || "value" in arg || "json" in arg || "doc" in arg || "document" in arg;
  const hasOtherColsKey =
    "otherColumns" in arg || "other_columns" in arg || "additionalColumns" in arg ||
    "additional_columns" in arg || "extraColumns" in arg || "extra_columns" in arg;
  return hasJsonDocKey && hasOtherColsKey;
}

function isMergeDataOptions(arg: Record<string, unknown>): boolean {
  const argKeys = Object.keys(arg);
  if (argKeys.length === 0 || !argKeys.every((k) => ALLOWED_MERGE_OPTION_KEYS.has(k))) {
    return false;
  }
  const hasValidMergeDataValue = MERGE_DATA_CANDIDATE_KEYS.some((k) => {
    if (!(k in arg)) return false;
    if (k === "mergeData" || k === "merge_data") return true;
    const v: unknown = Reflect.get(arg, k);
    return (
      isRecord(v) ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]" ||
      (typeof v === "string" && v.trim().startsWith("{") && v.trim().endsWith("}"))
    );
  });
  if (!hasValidMergeDataValue) return false;
  const hasOptionKey =
    DEEP_OPTION_KEYS.some((k) => k in arg) ||
    VERSION_OPTION_KEYS.some((k) => k in arg) ||
    COND_OPTION_KEYS.some((k) => k in arg);
  if (!hasOptionKey) return false;
  if ("mergeData" in arg || "merge_data" in arg || "patch" in arg) return true;

  const deepOk = DEEP_OPTION_KEYS.every((k) => {
    if (!(k in arg)) return true;
    const v: unknown = Reflect.get(arg, k);
    return (
      typeof v === "boolean" ||
      (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim()))
    );
  });
  const versionOk = VERSION_OPTION_KEYS.every((k) => {
    if (!(k in arg)) return true;
    const v: unknown = Reflect.get(arg, k);
    return typeof v === "number" || (typeof v === "string" && /^\s*-?\d+\s*$/.test(v));
  });
  const condOk = ["filter", "condition", "where"].every((k) => {
    if (!(k in arg)) return true;
    const v: unknown = Reflect.get(arg, k);
    if (typeof v === "string") {
      const trimmed = v.trim();
      return /[=<>!()\s]/.test(trimmed) || trimmed.startsWith("{") || trimmed.startsWith("[");
    }
    return Array.isArray(v) || isRecord(v);
  });
  return deepOk && versionOk && condOk;
}

const VALUE_OPTION_KEYS_BASE = new Set([
  "column", "columnName", "column_name", "col", "field",
  "jsonColumn", "json_column", "dataColumn", "data_column",
  "value", "newValue", "new_value", "data", "item", "element",
  "conditions", "condition", "filter", "where", "whereClause", "where_clause",
  "expectedVersion", "expected_version", "version",
  "schema", "database", "db", "alias",
]);

const VALUE_OPTION_KEYS_WITH_PATH = new Set([
  ...VALUE_OPTION_KEYS_BASE,
  "sets", "updates", "entries", "path", "jsonPath", "arrayPath", "targetPath", "objectPath", "paths",
]);

function isValueOptions(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  result: Record<string, unknown>,
): boolean {
  if (
    (scopedKey === undefined || scopedKey.startsWith("admin.")) &&
    (methodName === "pragmaSettings" ||
      methodName === "pragma" ||
      scopedKey === "admin.pragmaSettings" ||
      scopedKey === "admin.pragma")
  ) {
    const keys = Object.keys(arg);
    if (keys.length === 0 || keys.every((k) => PRAGMA_OPTION_KEYS.has(k))) {
      return true;
    }
  }
  const hasPathAlready = result["path"] !== undefined;
  const allowedKeys = hasPathAlready
    ? VALUE_OPTION_KEYS_BASE
    : VALUE_OPTION_KEYS_WITH_PATH;
  const argKeys = Object.keys(arg);
  if (argKeys.length === 0 || !argKeys.every((k) => allowedKeys.has(k))) {
    return false;
  }
  if (!hasPathAlready && "sets" in arg && Array.isArray(arg["sets"])) return true;
  const hasValKey =
    "value" in arg || "newValue" in arg || "new_value" in arg ||
    "data" in arg || "item" in arg || "element" in arg;
  const hasOtherOpt =
    "conditions" in arg || "condition" in arg || "filter" in arg ||
    "where" in arg || "whereClause" in arg || "where_clause" in arg ||
    "expectedVersion" in arg || "expected_version" in arg || "version" in arg ||
    "schema" in arg || "database" in arg || "db" in arg || "alias" in arg ||
    (!hasPathAlready &&
      ("path" in arg || "jsonPath" in arg || "arrayPath" in arg ||
        "targetPath" in arg || "objectPath" in arg || "paths" in arg));
  return hasValKey && hasOtherOpt;
}

export function shouldBreakCoreJsonObjectParam(
  key: string,
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  result: Record<string, unknown>,
): boolean {
  if (key === "filterPaths") {
    const argKeys = Object.keys(arg);
    if (argKeys.length > 0 && argKeys.every((k) => JSON_QUERY_OPTION_KEYS.has(k))) {
      return true;
    }
  }
  if (key === "data" && isConditionalUpdateOrUpsertOptions(arg, methodName, scopedKey)) {
    return true;
  }
  if (key === "rows" && isBatchInsertOptions(arg, methodName, scopedKey)) {
    return true;
  }
  if (key === "data" && isJsonInsertOptions(arg, methodName, scopedKey)) {
    return true;
  }
  if (
    key === "otherColumns" &&
    ("otherColumns" in arg || "other_columns" in arg || "additionalColumns" in arg ||
      "additional_columns" in arg || "extraColumns" in arg || "extra_columns" in arg)
  ) {
    return true;
  }
  if (key === "mergeData" && isMergeDataOptions(arg)) {
    return true;
  }
  if (key === "value" && isValueOptions(arg, methodName, scopedKey, result)) {
    return true;
  }
  return false;
}
