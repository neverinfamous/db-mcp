/**
 * SQLite Anomaly Detection Input Preprocessing
 *
 * Input alias normalization and Code Mode gating for sqlite_detect_query_anomalies.
 */

import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { splitDottedTableColumn } from "../stats/helpers.js";

const INVALID_ANOMALY_INPUT = Symbol.for("db-mcp.invalid-anomaly-input");

const isSetLike = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isMapLike = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

const hasDirtyObjectMeta = (obj: object): boolean =>
  Object.getOwnPropertySymbols(obj).length > 0 ||
  Object.hasOwn(obj, "__proto__") ||
  Object.getOwnPropertyNames(obj).includes("__proto__");

const hasDisallowedDirectConditionContainer = (val: unknown): boolean => {
  if (isMapLike(val) || isSetLike(val)) return true;
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    if (hasExtraContainerProperties(items, true) || hasDirtyObjectMeta(items)) {
      return true;
    }
    return items.some(
      (item) =>
        isMapLike(item) ||
        isSetLike(item) ||
        (typeof item === "object" && item !== null && hasDirtyObjectMeta(item)),
    );
  }
  return typeof val === "object" && val !== null && hasDirtyObjectMeta(val);
};

const unwrapSingleScalarContainer = (val: unknown): unknown => {
  const arr: unknown[] | undefined = isSetLike(val)
    ? Array.from(val)
    : Array.isArray(val)
      ? (val as unknown[])
      : undefined;
  if (arr?.length === 1) return arr[0];
  return val;
};

/**
 * Normalize parameter aliases and polymorphism for detectQueryAnomalies before Zod parsing.
 * Gates positional/tuple/container/argument-swapping/undocumented-alias heuristics behind
 * `isCodeMode === true` so direct MCP calls validate literal inputs deterministically.
 */
export function preprocessDetectAnomaliesInput(
  params: unknown,
  isCodeMode = false,
): unknown {
  if (params === undefined) return {};
  if (isCodeMode) {
    if (params !== null && isMapLike(params)) {
      params = Object.fromEntries(params);
    }
    if (params !== null && isSetLike(params)) {
      params = Array.from(params);
    }
    if (Array.isArray(params)) {
      const arr = params as unknown[];
      if (arr.length === 1) {
        const first = arr[0];
        if (isRecord(first) || (first !== null && isMapLike(first))) {
          return preprocessDetectAnomaliesInput(first, true);
        }
        if (typeof first === "string") {
          return preprocessDetectAnomaliesInput({ table: first }, true);
        }
      } else if (
        arr.length >= 2 &&
        arr.every((item) => typeof item === "string")
      ) {
        return preprocessDetectAnomaliesInput({ columns: arr }, true);
      }
    }
  }
  if (!isPlainZeroArgObject(params) || hasDirtyObjectMeta(params)) {
    return INVALID_ANOMALY_INPUT;
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(params)) {
    if (typeof val === "symbol" || typeof val === "function") {
      return INVALID_ANOMALY_INPUT;
    }
    if (val === null && key !== "table") continue;
    Object.defineProperty(normalized, key, {
      value: val,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (!isCodeMode) {
    for (const condKey of [
      "conditions",
      "condition",
      "filter",
      "whereClause",
      "where",
    ]) {
      if (
        Object.hasOwn(normalized, condKey) &&
        hasDisallowedDirectConditionContainer(normalized[condKey])
      ) {
        return INVALID_ANOMALY_INPUT;
      }
    }
  }
  const pickAlias = (primaryKey: string, aliasKeys: string[]): void => {
    const cur = normalized[primaryKey];
    const isEmptyStr =
      typeof cur === "string" && unquoteIdentifier(cur).trim() === "";
    if (cur === undefined || cur === null || isEmptyStr) {
      const nonEmpty = aliasKeys
        .map((k) => normalized[k])
        .find(
          (v) =>
            v !== undefined &&
            v !== null &&
            !(typeof v === "string" && unquoteIdentifier(v).trim() === ""),
        );
      if (nonEmpty !== undefined) {
        normalized[primaryKey] = nonEmpty;
        return;
      }
      if (cur === undefined || cur === null) {
        const anyDefined = aliasKeys
          .map((k) => normalized[k])
          .find((v) => v !== undefined);
        if (anyDefined !== undefined) normalized[primaryKey] = anyDefined;
      }
    }
  };
  pickAlias(
    "table",
    isCodeMode
      ? ["tableName", "table_name", "tbl", "name"]
      : ["tableName", "tbl", "name"],
  );
  pickAlias("schema", ["database", "db", "alias"]);
  pickAlias(
    "column",
    isCodeMode ? ["columnName", "column_name", "col", "field"] : ["columnName", "col"],
  );
  if (isCodeMode) {
    pickAlias("columns", [
      "cols",
      "columnNames",
      "column_names",
      "fields",
      "selectColumns",
      "select_columns",
    ]);
    if (isSetLike(normalized["schema"])) {
      normalized["schema"] = Array.from(normalized["schema"]);
    }
    if (
      Array.isArray(normalized["schema"]) &&
      normalized["schema"].length === 1
    ) {
      normalized["schema"] = normalized["schema"][0];
    }
    if (isSetLike(normalized["table"])) {
      normalized["table"] = Array.from(normalized["table"]);
    }
    if (Array.isArray(normalized["table"])) {
      const tblArr = normalized["table"] as unknown[];
      if (tblArr.length === 1) {
        normalized["table"] = tblArr[0];
      } else if (
        tblArr.length >= 2 &&
        tblArr.every((item): item is string => typeof item === "string")
      ) {
        const firstStr = tblArr[0] ?? "";
        const cleanFirst = unquoteIdentifier(firstStr).trim().toLowerCase();
        if (
          tblArr.length === 2 &&
          ["main", "temp"].includes(cleanFirst) &&
          normalized["schema"] === undefined
        ) {
          normalized["schema"] = firstStr;
          normalized["table"] = tblArr[1];
        } else if (
          normalized["column"] === undefined &&
          normalized["columns"] === undefined
        ) {
          const unqFirst = unquoteIdentifier(firstStr.trim());
          const splitFirst =
            splitDottedTableColumn(firstStr.trim()) ??
            (unqFirst !== firstStr.trim()
              ? splitDottedTableColumn(unqFirst)
              : null);
          if (splitFirst !== null) {
            normalized["columns"] = tblArr;
            Reflect.deleteProperty(normalized, "table");
          } else if (tblArr.length === 2) {
            normalized["table"] = firstStr;
            normalized["column"] = tblArr[1];
          } else {
            normalized["table"] = firstStr;
            normalized["columns"] = tblArr.slice(1);
          }
        }
      }
    }
    normalized["threshold"] ??=
      normalized["zScore"] ??
      normalized["zscore"] ??
      normalized["z_score"] ??
      normalized["minZScore"] ??
      normalized["min_z_score"];
    normalized["limit"] ??=
      normalized["maxResults"] ??
      normalized["max_results"] ??
      normalized["max"] ??
      normalized["topK"] ??
      normalized["top_k"] ??
      normalized["maxAnomalies"] ??
      normalized["max_anomalies"];
    if (normalized["threshold"] !== undefined) {
      normalized["threshold"] = unwrapSingleScalarContainer(
        normalized["threshold"],
      );
    }
    if (normalized["limit"] !== undefined) {
      normalized["limit"] = unwrapSingleScalarContainer(normalized["limit"]);
    }
    if (isSetLike(normalized["column"])) {
      normalized["column"] = Array.from(normalized["column"]);
    }
    if (isSetLike(normalized["columns"])) {
      normalized["columns"] = Array.from(normalized["columns"]);
    }
    if (
      typeof normalized["columns"] === "string" &&
      unquoteIdentifier(normalized["columns"]).trim() === "" &&
      normalized["column"] !== undefined
    ) {
      Reflect.deleteProperty(normalized, "columns");
    }
    if (
      typeof normalized["column"] === "string" &&
      unquoteIdentifier(normalized["column"]).trim() === "" &&
      normalized["columns"] !== undefined
    ) {
      Reflect.deleteProperty(normalized, "column");
    }
    if (
      Array.isArray(normalized["column"]) &&
      normalized["columns"] === undefined
    ) {
      normalized["columns"] = normalized["column"];
      Reflect.deleteProperty(normalized, "column");
    } else if (typeof normalized["columns"] === "string") {
      const trimmedCols = normalized["columns"].trim();
      if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
        try {
          const parsedCols = JSON.parse(trimmedCols) as unknown;
          if (Array.isArray(parsedCols)) normalized["columns"] = parsedCols;
        } catch {
          // Leave as string to fall through below
        }
      }
      if (typeof normalized["columns"] === "string") {
        normalized["column"] ??= normalized["columns"];
        Reflect.deleteProperty(normalized, "columns");
      }
    }
    if (
      typeof normalized["column"] === "string" &&
      normalized["columns"] === undefined
    ) {
      const trimmedCol = normalized["column"].trim();
      if (trimmedCol.startsWith("[") && trimmedCol.endsWith("]")) {
        try {
          const parsedCols = JSON.parse(trimmedCol) as unknown;
          if (Array.isArray(parsedCols)) {
            normalized["columns"] = parsedCols;
            Reflect.deleteProperty(normalized, "column");
          }
        } catch {
          // Keep as literal string column
        }
      }
    }
  }
  const hasExplicitTable =
    typeof normalized["table"] === "string" &&
    unquoteIdentifier(normalized["table"]).trim() !== "";
  if (!hasExplicitTable && normalized["table"] === undefined) {
    if (typeof normalized["column"] === "string") {
      const rawCol = normalized["column"].trim();
      const unqCol = unquoteIdentifier(rawCol);
      const split =
        splitDottedTableColumn(rawCol) ??
        (unqCol !== rawCol ? splitDottedTableColumn(unqCol) : null);
      if (split !== null) {
        normalized["table"] = split.table;
        normalized["column"] = split.column;
      }
    } else if (
      Array.isArray(normalized["columns"]) &&
      normalized["columns"].length > 0 &&
      typeof normalized["columns"][0] === "string"
    ) {
      const firstCol = normalized["columns"][0].trim();
      const unqFirst = unquoteIdentifier(firstCol);
      const split =
        splitDottedTableColumn(firstCol) ??
        (unqFirst !== firstCol ? splitDottedTableColumn(unqFirst) : null);
      if (split !== null) {
        normalized["table"] = split.table;
      } else if (isCodeMode && normalized["columns"].length === 1) {
        normalized["table"] = normalized["columns"][0];
        Reflect.deleteProperty(normalized, "columns");
      } else if (
        isCodeMode &&
        normalized["columns"].every((item) => typeof item === "string")
      ) {
        normalized["table"] = normalized["columns"][0];
        normalized["columns"] = normalized["columns"].slice(1);
      }
    }
  }
  normalized["conditions"] ??= normalized["condition"] ?? normalized["filter"];
  normalized["whereClause"] ??= isCodeMode
    ? (normalized["where"] ?? normalized["where_clause"])
    : normalized["where"];
  if (typeof normalized["conditions"] === "string") {
    try {
      const parsed = JSON.parse(normalized["conditions"]) as unknown;
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        normalized["whereClause"] ??= normalized["conditions"];
        Reflect.deleteProperty(normalized, "conditions");
      }
    } catch {
      normalized["whereClause"] ??= normalized["conditions"];
      Reflect.deleteProperty(normalized, "conditions");
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (
      Array.isArray(normalized["whereClause"]) ||
      isRecord(normalized["whereClause"])
    ) {
      normalized["conditions"] ??= normalized["whereClause"];
      Reflect.deleteProperty(normalized, "whereClause");
    } else if (
      typeof normalized["whereClause"] === "string" &&
      normalized["conditions"] === undefined
    ) {
      const trimmedWhere = normalized["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            normalized["conditions"] = parsed;
            Reflect.deleteProperty(normalized, "whereClause");
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }
  if (isCodeMode) {
    // [INVARIANT] Strip consumed Code Mode alias keys after mapping so
    // DetectAnomaliesValidationSchema (.strict()) rejects genuinely unknown keys.
    for (const internalAlias of [
      "table_name",
      "column_name",
      "field",
      "cols",
      "columnNames",
      "column_names",
      "fields",
      "selectColumns",
      "select_columns",
      "zScore",
      "zscore",
      "z_score",
      "minZScore",
      "min_z_score",
      "maxResults",
      "max_results",
      "max",
      "topK",
      "top_k",
      "maxAnomalies",
      "max_anomalies",
      "where_clause",
    ]) {
      Reflect.deleteProperty(normalized, internalAlias);
    }
  }
  return normalized;
}
