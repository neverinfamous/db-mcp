/**
 * Code Mode Coercion Helpers, Container Unwrappers & Alias Maps
 * for sqlite_stats_outliers and sqlite_stats_regression
 *
 * Cycle-free Code Mode coercion utilities (no imports from `codemode/` or `tools/`).
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import {
  isMapValue,
  isSetValue,
  mapCleanMapEntries,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import { coerceDegree, coerceOutlierMethod } from "./helpers.js";
import {
  coerceStatsNumber,
  parseCorrelationColumnsList,
} from "./percentile-corr-coercion.js";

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
  if (hasDeepDirtyStatsValue(rawVal, true)) return INVALID_STATS_INPUT;
  const unwrapped = unwrapSingleStatsValue(rawVal);
  if (hasDeepDirtyStatsValue(unwrapped, true)) return INVALID_STATS_INPUT;
  return coerceOutlierMethod(unwrapped);
};

export const coerceRegressionDegree = (rawVal: unknown): unknown => {
  if (hasDeepDirtyStatsValue(rawVal, true)) return INVALID_STATS_INPUT;
  const unwrapped = unwrapSingleStatsValue(rawVal);
  if (hasDeepDirtyStatsValue(unwrapped, true)) return INVALID_STATS_INPUT;
  const coerced = coerceDegree(unwrapped);
  return typeof coerced === "number" ? coerced : coerceStatsNumber(coerced);
};

export const coerceRegressionColumnsField = (rawCols: unknown): unknown => {
  if (rawCols === undefined || rawCols === null) return undefined;
  if (hasDeepDirtyStatsValue(rawCols, true)) return INVALID_STATS_INPUT;
  const parsed = parseCorrelationColumnsList(rawCols);
  return parsed ?? rawCols;
};

const isWhereString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v)
  );
};

const isNumericToken = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const clean = v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return (
      clean !== "" && !/^0[xbo]/i.test(clean) && Number.isFinite(Number(clean))
    );
  }
  return false;
};

const isMethodToken = (v: unknown): boolean =>
  typeof v === "string" &&
  [
    "iqr",
    "zscore",
    "z-score",
    "z_score",
    "interquartile",
    "interquartile_range",
  ].includes(
    v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_"),
  );

const isDegreeStringToken = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:linear|quadratic|cubic|poly(?:nomial)?[_-\s]*[23])$/i.test(
    v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim(),
  );

const isTwoColTupleOrCsv = (v: unknown): boolean => {
  if (Array.isArray(v)) {
    return v.length === 2 && v.every((c) => typeof c === "string");
  }
  if (isSetValue(v)) {
    const arr = Array.from(v);
    return arr.length === 2 && arr.every((c) => typeof c === "string");
  }
  if (typeof v === "string") {
    const parsed = parseCorrelationColumnsList(v);
    return parsed !== null && parsed.length === 2;
  }
  return false;
};

function mapOutlierPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  if (tupleArr.length === 2) {
    const arg0 = tupleArr[0];
    const arg1 = tupleArr[1];
    if (
      typeof arg0 === "string" &&
      arg0.includes(".") &&
      (isMethodToken(arg1) ||
        isNumericToken(arg1) ||
        isWhereString(arg1) ||
        Array.isArray(arg1) ||
        isRecord(arg1))
    ) {
      const out: Record<string, unknown> = { table: arg0 };
      if (isMethodToken(arg1)) out["method"] = arg1;
      else if (isNumericToken(arg1)) out["threshold"] = arg1;
      else out["conditions"] = arg1;
      return out;
    }
    const out: Record<string, unknown> = {};
    if (arg0 !== undefined) out["table"] = arg0;
    if (arg1 !== undefined) out["column"] = arg1;
    return out;
  }

  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
  const restKeys = ["method", "threshold", "maxOutliers", "conditions"] as const;
  for (let i = 2; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isMethodToken(arg) && !("method" in out)) {
      out["method"] = arg;
    } else if (isNumericToken(arg)) {
      if (!("threshold" in out)) out["threshold"] = arg;
      else if (!("maxOutliers" in out)) out["maxOutliers"] = arg;
      else if (!("limit" in out)) out["limit"] = arg;
      else {
        const fallback = restKeys.find((k) => !(k in out));
        if (fallback !== undefined) out[fallback] = arg;
      }
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetValue(arg) ||
        isWhereString(arg)) &&
      !("conditions" in out)
    ) {
      out["conditions"] = arg;
    } else if (typeof arg === "string" && !("method" in out)) {
      out["method"] = arg;
    } else if (!("conditions" in out)) {
      out["conditions"] = arg;
    }
  }
  return out;
}

function mapRegressionPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  const isColsAt0 = tupleArr.length >= 2 && isTwoColTupleOrCsv(tupleArr[0]);
  const isColsTuple =
    !isColsAt0 && tupleArr.length >= 2 && isTwoColTupleOrCsv(tupleArr[1]);
  const out: Record<string, unknown> = {};
  let startIdx: number;
  if (isColsAt0) {
    out["columns"] = tupleArr[0];
    startIdx = 1;
  } else if (isColsTuple) {
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    out["columns"] = tupleArr[1];
    startIdx = 2;
  } else {
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["xColumn"] = tupleArr[1];
    if (tupleArr[2] !== undefined) out["yColumn"] = tupleArr[2];
    startIdx = 3;
  }

  for (let i = startIdx; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if ((isNumericToken(arg) || isDegreeStringToken(arg)) && !("degree" in out)) {
      out["degree"] = arg;
    } else if (
      isColsAt0 &&
      typeof arg === "string" &&
      !isWhereString(arg) &&
      !isNumericToken(arg) &&
      !isDegreeStringToken(arg) &&
      !("table" in out)
    ) {
      out["table"] = arg;
    } else if (
      (Array.isArray(arg) || isRecord(arg) || isWhereString(arg)) &&
      !("conditions" in out)
    ) {
      out["conditions"] = arg;
    } else if (!("degree" in out)) {
      out["degree"] = arg;
    } else if (!("conditions" in out)) {
      out["conditions"] = arg;
    }
  }
  return out;
}

export function unwrapStatsContainerGeneric(
  raw: unknown,
  mapPositional: (tupleArr: unknown[]) => Record<string, unknown>,
): unknown {
  if (hasDeepDirtyStatsValue(raw, true)) {
    return INVALID_STATS_INPUT;
  }
  if (isMapValue(raw)) {
    return mapCleanMapEntries(raw);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(raw)) {
    tupleArr = raw;
  } else if (isSetValue(raw)) {
    tupleArr = Array.from(raw);
  } else if (isRecord(raw) && "table" in raw) {
    const tblVal = raw["table"];
    const restKeys = Object.keys(raw).filter((k) => k !== "table");
    if (restKeys.length === 0) {
      if (Array.isArray(tblVal)) tupleArr = tblVal;
      else if (isSetValue(tblVal)) tupleArr = Array.from(tblVal);
      else if (isMapValue(tblVal)) return mapCleanMapEntries(tblVal);
    } else if (isMapValue(tblVal)) {
      const rest = copySafeOwnStatsProps(raw);
      Reflect.deleteProperty(rest, "table");
      return { ...mapCleanMapEntries(tblVal), ...rest };
    } else if (Array.isArray(tblVal) || isSetValue(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (
        arr.length >= 3 ||
        (arr.length === 2 && !arr.every((x) => typeof x === "string"))
      ) {
        const unwrapped = unwrapStatsContainerGeneric(arr, mapPositional);
        if (isRecord(unwrapped)) {
          const rest = copySafeOwnStatsProps(raw);
          Reflect.deleteProperty(rest, "table");
          return { ...unwrapped, ...rest };
        }
      }
    }
  }
  if (tupleArr === undefined) return raw;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapValue(single)) return mapCleanMapEntries(single);
    if (Array.isArray(single) || isSetValue(single)) {
      return unwrapStatsContainerGeneric(single, mapPositional);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapPositional(tupleArr);
}

/** Unwrap Code Mode Map/Set/Array containers for `sqlite_stats_outliers`. */
export function unwrapOutlierCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapOutlierPositionalTuple);
}

/** Unwrap Code Mode Map/Set/Array containers for `sqlite_stats_regression`. */
export function unwrapRegressionCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapRegressionPositionalTuple);
}
