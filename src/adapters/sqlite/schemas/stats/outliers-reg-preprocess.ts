/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_outliers and sqlite_stats_regression
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, `columns` 2-element and
 * 3-element tuple/CSV shorthands, and rejects non-plain objects (`Date`,
 * `RegExp`, `ArrayBuffer`, `TypedArray`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import { coerceDegree, coerceOutlierMethod } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  parseCorrelationColumnsList,
  splitCommaCorrelationColumns,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";

export { coerceStatsNumber };

export const splitCommaRegressionColumns = splitCommaCorrelationColumns;
export const parseRegressionColumnsList = parseCorrelationColumnsList;

const OUTLIER_COLUMN_CANDIDATE_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

const OUTLIER_NON_SCALAR_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

const REGRESSION_NON_SCALAR_KEYS = new Set<string>([
  "columns",
  "cols",
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const OUTLIER_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  z_threshold: "zThreshold",
  iqr_multiplier: "iqrMultiplier",
  max_outliers: "maxOutliers",
  max_results: "maxResults",
  max_rows: "maxRows",
  where_clause: "whereClause",
};

export const OUTLIER_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  multiplier: "threshold",
  zThreshold: "threshold",
  iqrMultiplier: "threshold",
  max: "maxOutliers",
  maxResults: "maxOutliers",
  maxRows: "maxOutliers",
  n: "maxOutliers",
  top: "maxOutliers",
  count: "maxOutliers",
};

export const REGRESSION_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  where_clause: "whereClause",
  x_column: "xColumn",
  x_column_name: "xColumnName",
  column_1: "column1",
  col_1: "col1",
  column_name_1: "columnName1",
  column1_name: "column1Name",
  field_1: "field1",
  target_column_1: "targetColumn1",
  column_x: "columnX",
  col_x: "colX",
  independent_column: "independent",
  y_column: "yColumn",
  y_column_name: "yColumnName",
  column_2: "column2",
  col_2: "col2",
  column_name_2: "columnName2",
  column2_name: "column2Name",
  field_2: "field2",
  target_column_2: "targetColumn2",
  column_y: "columnY",
  col_y: "colY",
  dependent_column: "dependent",
  poly_degree: "polyDegree",
  polynomial_degree: "polynomialDegree",
};

export const REGRESSION_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  x: "xColumn",
  col1: "xColumn",
  column1: "xColumn",
  independent: "xColumn",
  xColumnName: "xColumn",
  columnName1: "xColumn",
  column1Name: "xColumn",
  field1: "xColumn",
  targetColumn1: "xColumn",
  columnX: "xColumn",
  colX: "xColumn",
  y: "yColumn",
  col2: "yColumn",
  column2: "yColumn",
  dependent: "yColumn",
  yColumnName: "yColumn",
  columnName2: "yColumn",
  column2Name: "yColumn",
  field2: "yColumn",
  targetColumn2: "yColumn",
  columnY: "yColumn",
  colY: "yColumn",
  order: "degree",
  polyDegree: "degree",
  polynomialDegree: "degree",
  type: "degree",
};

export const coerceOutlierMethodStrict = (rawVal: unknown): unknown => {
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const unwrapped = unwrapSingleStatsValue(rawVal);
  if (isNonPlainStatsObject(unwrapped)) return INVALID_STATS_INPUT;
  return coerceOutlierMethod(unwrapped);
};

export const coerceRegressionDegree = (rawVal: unknown): unknown => {
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const unwrapped = unwrapSingleStatsValue(rawVal);
  if (isNonPlainStatsObject(unwrapped)) return INVALID_STATS_INPUT;
  const coerced = coerceDegree(unwrapped);
  return typeof coerced === "number" ? coerced : coerceStatsNumber(coerced);
};

export const coerceRegressionColumnsField = (rawCols: unknown): unknown => {
  if (rawCols === undefined || rawCols === null) return undefined;
  if (isNonPlainStatsObject(rawCols)) return INVALID_STATS_INPUT;
  const parsed = parseRegressionColumnsList(rawCols);
  return parsed ?? rawCols;
};

function normalizeOutlierTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = OUTLIER_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitColumn) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    preObj["table"] =
      ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
        ? `${t1}.${t0}`
        : `${t0}.${t1}`;
  }
}

export function preprocessOutlierPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsOutliers");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, OUTLIER_SNAKE_ALIAS_MAP);
  normalizeOutlierTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!OUTLIER_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, OUTLIER_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, OUTLIER_ALIAS_MAP);
  return obj;
}

export function preprocessOutlierInput(raw: unknown): unknown {
  const pre = preprocessOutlierPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (typeof obj["column"] === "string" && isUnsetIdent(obj["table"])) {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}

export function preprocessRegressionPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsRegression");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, REGRESSION_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (!REGRESSION_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  if ("cols" in preObj) {
    const colsVal = preObj["cols"];
    if (colsVal === null || colsVal === undefined) {
      Reflect.deleteProperty(preObj, "cols");
    } else if (preObj["columns"] === undefined || preObj["columns"] === null) {
      preObj["columns"] = isNonPlainStatsObject(colsVal)
        ? INVALID_STATS_INPUT
        : colsVal;
      Reflect.deleteProperty(preObj, "cols");
    }
  }
  if (preObj["columns"] === null) {
    Reflect.deleteProperty(preObj, "columns");
  } else if (isNonPlainStatsObject(preObj["columns"])) {
    preObj["columns"] = INVALID_STATS_INPUT;
  }

  const moved = resolveAliasesMoved(preObj, REGRESSION_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, REGRESSION_ALIAS_MAP);
  return obj;
}

export function preprocessRegressionInput(raw: unknown): unknown {
  const pre = preprocessRegressionPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };

  if (obj["columns"] !== undefined) {
    const parsedCols = parseRegressionColumnsList(obj["columns"]);
    const hasTbl = !isUnsetIdent(obj["table"]);
    const hasXCol = !isUnsetIdent(obj["xColumn"]);
    const hasYCol = !isUnsetIdent(obj["yColumn"]);
    if (parsedCols !== null && parsedCols.length === 2) {
      if (!hasXCol) obj["xColumn"] = parsedCols[0];
      if (!hasYCol) obj["yColumn"] = parsedCols[1];
      Reflect.deleteProperty(obj, "columns");
    } else if (
      !hasTbl &&
      !hasXCol &&
      !hasYCol &&
      parsedCols !== null &&
      parsedCols.length === 3
    ) {
      obj["table"] = parsedCols[0];
      obj["xColumn"] = parsedCols[1];
      obj["yColumn"] = parsedCols[2];
      Reflect.deleteProperty(obj, "columns");
    } else if (!hasXCol || !hasYCol) {
      obj["columns"] = INVALID_STATS_INPUT;
    } else {
      Reflect.deleteProperty(obj, "columns");
    }
  }

  if (isUnsetIdent(obj["table"])) {
    if (typeof obj["xColumn"] === "string") {
      const split =
        splitDottedRef(obj["xColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["xColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["xColumn"] = split.column;
      }
    } else if (typeof obj["yColumn"] === "string") {
      const split =
        splitDottedRef(obj["yColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["yColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["yColumn"] = split.column;
      }
    }
  } else if (
    typeof obj["table"] === "string" &&
    isUnsetIdent(obj["xColumn"]) &&
    !isUnsetIdent(obj["yColumn"])
  ) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["xColumn"] = split.column;
    }
  } else if (
    typeof obj["table"] === "string" &&
    !isUnsetIdent(obj["xColumn"]) &&
    isUnsetIdent(obj["yColumn"])
  ) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (
      split !== null &&
      !["main", "temp"].includes(
        unquoteIdentifier(split.table.trim()).trim().toLowerCase(),
      )
    ) {
      obj["table"] = split.table;
      obj["yColumn"] = obj["xColumn"];
      obj["xColumn"] = split.column;
    }
  }

  return obj;
}
