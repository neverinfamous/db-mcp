/**
 * Code Mode Input Preprocessor for `sqlite_detect_query_anomalies`
 *
 * Cycle-free companion module (imports only `utils/`, `schemas/where.js`, and
 * `anomaly-dirty-guards.js`) so `schemas/performance/detectors.ts` avoids
 * circular ESM imports with `tools/` or `codemode/`.
 */

import {
  splitDottedTableColumn,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  FORBIDDEN_ANOMALY_OWN_KEYS,
  defineCleanAnomalyProp,
  hasJsonForbiddenKeysDeep,
  isAnomalyMapLike,
  isAnomalySetLike,
} from "./anomaly-dirty-guards.js";
import {
  extractCleanCodeModeMap,
  hasDirtyCodeModeRoot,
} from "./anomaly-codemode-dirty-guards.js";

const parseSafeJson = (
  raw: string,
): { ok: true; value: unknown; forbidden: boolean } | { ok: false } => {
  try {
    const value: unknown = JSON.parse(raw);
    return { ok: true, value, forbidden: hasJsonForbiddenKeysDeep(value) };
  } catch {
    return { ok: false };
  }
};

/** Sentinel emitted when Code Mode preprocessing rejects cycles, dirty containers, or non-plain objects. */
export const INVALID_ANOMALY_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-anomaly-code-mode-input",
);

const CODE_MODE_INTERNAL_ALIASES = [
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
] as const;

const unwrapSingleScalarContainer = (val: unknown): unknown => {
  const arr: unknown[] | undefined = isAnomalySetLike(val)
    ? Array.from(val)
    : Array.isArray(val)
      ? (val as unknown[])
      : undefined;
  if (arr?.length === 1) return arr[0];
  return val;
};

const pickCodeModeAlias = (
  normalized: Record<string, unknown>,
  primaryKey: string,
  aliasKeys: string[],
): void => {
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
      defineCleanAnomalyProp(normalized, primaryKey, nonEmpty);
      return;
    }
    if (cur === undefined || cur === null) {
      const anyDefined = aliasKeys
        .map((k) => normalized[k])
        .find((v) => v !== undefined);
      if (anyDefined !== undefined) {
        defineCleanAnomalyProp(normalized, primaryKey, anyDefined);
      }
    }
  }
};

const unwrapCodeModeColumnsAndTable = (
  normalized: Record<string, unknown>,
): boolean => {
  for (const key of ["schema", "table", "column", "columns"] as const) {
    if (isAnomalySetLike(normalized[key])) {
      defineCleanAnomalyProp(normalized, key, Array.from(normalized[key]));
    }
  }
  if (
    Array.isArray(normalized["schema"]) &&
    normalized["schema"].length === 1
  ) {
    defineCleanAnomalyProp(normalized, "schema", normalized["schema"][0]);
  }
  if (Array.isArray(normalized["table"])) {
    const tblArr = normalized["table"] as unknown[];
    if (tblArr.length === 1) {
      defineCleanAnomalyProp(normalized, "table", tblArr[0]);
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
        defineCleanAnomalyProp(normalized, "schema", firstStr);
        defineCleanAnomalyProp(normalized, "table", tblArr[1]);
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
          defineCleanAnomalyProp(normalized, "columns", tblArr);
          Reflect.deleteProperty(normalized, "table");
        } else if (tblArr.length === 2) {
          defineCleanAnomalyProp(normalized, "table", firstStr);
          defineCleanAnomalyProp(normalized, "column", tblArr[1]);
        } else {
          defineCleanAnomalyProp(normalized, "table", firstStr);
          defineCleanAnomalyProp(normalized, "columns", tblArr.slice(1));
        }
      }
    }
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
    defineCleanAnomalyProp(normalized, "columns", normalized["column"]);
    Reflect.deleteProperty(normalized, "column");
  } else if (typeof normalized["columns"] === "string") {
    const trimmedCols = normalized["columns"].trim();
    if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
      const parsedCols = parseSafeJson(trimmedCols);
      if (parsedCols.ok) {
        if (parsedCols.forbidden) return false;
        if (Array.isArray(parsedCols.value)) {
          defineCleanAnomalyProp(normalized, "columns", parsedCols.value);
        }
      }
    }
    if (typeof normalized["columns"] === "string") {
      if (normalized["column"] === undefined) {
        defineCleanAnomalyProp(normalized, "column", normalized["columns"]);
      }
      Reflect.deleteProperty(normalized, "columns");
    }
  }
  if (
    typeof normalized["column"] === "string" &&
    normalized["columns"] === undefined
  ) {
    const trimmedCol = normalized["column"].trim();
    if (trimmedCol.startsWith("[") && trimmedCol.endsWith("]")) {
      const parsedCols = parseSafeJson(trimmedCol);
      if (parsedCols.ok) {
        if (parsedCols.forbidden) return false;
        if (Array.isArray(parsedCols.value)) {
          defineCleanAnomalyProp(normalized, "columns", parsedCols.value);
          Reflect.deleteProperty(normalized, "column");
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
        defineCleanAnomalyProp(normalized, "table", split.table);
        defineCleanAnomalyProp(normalized, "column", split.column);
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
        defineCleanAnomalyProp(normalized, "table", split.table);
      } else if (normalized["columns"].length === 1) {
        defineCleanAnomalyProp(normalized, "table", normalized["columns"][0]);
        Reflect.deleteProperty(normalized, "columns");
      } else if (
        normalized["columns"].every((item) => typeof item === "string")
      ) {
        defineCleanAnomalyProp(normalized, "table", normalized["columns"][0]);
        defineCleanAnomalyProp(
          normalized,
          "columns",
          normalized["columns"].slice(1),
        );
      }
    }
  }
  return true;
};

const unwrapCodeModeWhereSlots = (
  normalized: Record<string, unknown>,
): boolean => {
  for (const condAlias of ["condition", "filter"] as const) {
    if (!Object.hasOwn(normalized, condAlias)) continue;
    if (normalized["conditions"] === undefined) {
      defineCleanAnomalyProp(normalized, "conditions", normalized[condAlias]);
    }
    Reflect.deleteProperty(normalized, condAlias);
  }
  const whereAlias = normalized["where"] ?? normalized["where_clause"];
  if (normalized["whereClause"] === undefined && whereAlias !== undefined) {
    defineCleanAnomalyProp(normalized, "whereClause", whereAlias);
  }
  Reflect.deleteProperty(normalized, "where");
  Reflect.deleteProperty(normalized, "where_clause");

  if (typeof normalized["conditions"] === "string") {
    const parsedCond = parseSafeJson(normalized["conditions"]);
    if (parsedCond.ok) {
      if (parsedCond.forbidden) return false;
      if (!Array.isArray(parsedCond.value) && !isRecord(parsedCond.value)) {
        if (normalized["whereClause"] === undefined) {
          defineCleanAnomalyProp(normalized, "whereClause", normalized["conditions"]);
        }
        Reflect.deleteProperty(normalized, "conditions");
      }
    } else {
      if (normalized["whereClause"] === undefined) {
        defineCleanAnomalyProp(normalized, "whereClause", normalized["conditions"]);
      }
      Reflect.deleteProperty(normalized, "conditions");
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (
      Array.isArray(normalized["whereClause"]) ||
      isAnomalySetLike(normalized["whereClause"]) ||
      isAnomalyMapLike(normalized["whereClause"]) ||
      isRecord(normalized["whereClause"])
    ) {
      if (normalized["conditions"] === undefined) {
        defineCleanAnomalyProp(normalized, "conditions", normalized["whereClause"]);
      }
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
        const parsedWhere = parseSafeJson(trimmedWhere);
        if (parsedWhere.ok) {
          if (parsedWhere.forbidden) return false;
          if (Array.isArray(parsedWhere.value) || isRecord(parsedWhere.value)) {
            defineCleanAnomalyProp(normalized, "conditions", parsedWhere.value);
            Reflect.deleteProperty(normalized, "whereClause");
          }
        }
      }
    }
  }

  if (normalized["conditions"] !== undefined) {
    if (isAnomalyMapLike(normalized["conditions"])) {
      const mapObj = extractCleanCodeModeMap(normalized["conditions"]);
      if (mapObj === null) {
        return false;
      }
      defineCleanAnomalyProp(
        normalized,
        "conditions",
        normalizeConditions(mapObj),
      );
    } else {
      defineCleanAnomalyProp(
        normalized,
        "conditions",
        normalizeConditions(normalized["conditions"]),
      );
    }
  }
  return true;
};

const unwrapCodeModeObject = (rawObj: Record<string, unknown>): unknown => {
  const normalized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rawObj)) {
    if (FORBIDDEN_ANOMALY_OWN_KEYS.has(key)) {
      return INVALID_ANOMALY_CODE_MODE_INPUT;
    }
    if (val === null && key !== "table") continue;
    defineCleanAnomalyProp(normalized, key, val);
  }

  pickCodeModeAlias(normalized, "table", [
    "tableName",
    "table_name",
    "tbl",
    "name",
  ]);
  pickCodeModeAlias(normalized, "schema", ["database", "db", "alias"]);
  pickCodeModeAlias(normalized, "column", [
    "columnName",
    "column_name",
    "col",
    "field",
  ]);
  pickCodeModeAlias(normalized, "columns", [
    "cols",
    "columnNames",
    "column_names",
    "fields",
    "selectColumns",
    "select_columns",
  ]);

  const thresholdAlias =
    normalized["threshold"] ??
    normalized["zScore"] ??
    normalized["zscore"] ??
    normalized["z_score"] ??
    normalized["minZScore"] ??
    normalized["min_z_score"];
  if (thresholdAlias !== undefined) {
    defineCleanAnomalyProp(
      normalized,
      "threshold",
      unwrapSingleScalarContainer(thresholdAlias),
    );
  }
  const limitAlias =
    normalized["limit"] ??
    normalized["maxResults"] ??
    normalized["max_results"] ??
    normalized["max"] ??
    normalized["topK"] ??
    normalized["top_k"] ??
    normalized["maxAnomalies"] ??
    normalized["max_anomalies"];
  if (limitAlias !== undefined) {
    defineCleanAnomalyProp(
      normalized,
      "limit",
      unwrapSingleScalarContainer(limitAlias),
    );
  }

  if (!unwrapCodeModeColumnsAndTable(normalized)) {
    return INVALID_ANOMALY_CODE_MODE_INPUT;
  }
  if (!unwrapCodeModeWhereSlots(normalized)) {
    return INVALID_ANOMALY_CODE_MODE_INPUT;
  }

  for (const internalAlias of CODE_MODE_INTERNAL_ALIASES) {
    Reflect.deleteProperty(normalized, internalAlias);
  }
  return normalized;
};

/**
 * Code Mode preprocessor for `sqlite_detect_query_anomalies`.
 * Rejects cycles, dirty containers, non-plain objects, Symbols, and forbidden
 * own keys while unwrapping `Map`/`Set`/positional arrays and `snake_case` aliases.
 */
export const preprocessDetectAnomaliesCodeModeInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return {};
  }
  if (hasDirtyCodeModeRoot(rawVal, new WeakSet())) {
    return INVALID_ANOMALY_CODE_MODE_INPUT;
  }
  let target: unknown = rawVal;
  if (isAnomalyMapLike(target)) {
    const mapped = extractCleanCodeModeMap(target);
    if (mapped === null) {
      return INVALID_ANOMALY_CODE_MODE_INPUT;
    }
    target = mapped;
  }
  if (isAnomalySetLike(target)) {
    target = Array.from(target);
  }
  if (Array.isArray(target)) {
    const arr = target as unknown[];
    if (arr.length === 0) {
      return {};
    }
    if (arr.length === 1) {
      const first = arr[0];
      if (first !== null && isAnomalyMapLike(first)) {
        const mapped = extractCleanCodeModeMap(first);
        if (mapped === null) {
          return INVALID_ANOMALY_CODE_MODE_INPUT;
        }
        return unwrapCodeModeObject(mapped);
      }
      if (isPlainZeroArgObject(first) && isRecord(first)) {
        return unwrapCodeModeObject(first);
      }
      if (typeof first === "string") {
        return unwrapCodeModeObject({ table: first });
      }
      return INVALID_ANOMALY_CODE_MODE_INPUT;
    }
    if (arr.every((item) => typeof item === "string")) {
      return unwrapCodeModeObject({ columns: arr });
    }
    return INVALID_ANOMALY_CODE_MODE_INPUT;
  }
  if (!isPlainZeroArgObject(target) || !isRecord(target)) {
    return INVALID_ANOMALY_CODE_MODE_INPUT;
  }
  return unwrapCodeModeObject(target);
};
