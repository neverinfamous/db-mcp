/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_outliers and sqlite_stats_regression
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, `columns` 2-element and
 * 3-element tuple/CSV shorthands, and rejects dirty containers, Symbols, own
 * `__proto__`, and non-plain objects (`Date`, `RegExp`, `ArrayBuffer`, `TypedArray`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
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
import {
  OUTLIER_ALIAS_MAP,
  OUTLIER_SNAKE_ALIAS_MAP,
  REGRESSION_ALIAS_MAP,
  REGRESSION_SNAKE_ALIAS_MAP,
  coerceOutlierMethodStrict,
  coerceRegressionColumnsField,
  coerceRegressionDegree,
  unwrapOutlierCodeModeContainer,
  unwrapRegressionCodeModeContainer,
} from "./outliers-reg-coercion.js";

export {
  OUTLIER_ALIAS_MAP,
  OUTLIER_SNAKE_ALIAS_MAP,
  REGRESSION_ALIAS_MAP,
  REGRESSION_SNAKE_ALIAS_MAP,
  coerceOutlierMethodStrict,
  coerceRegressionColumnsField,
  coerceRegressionDegree,
  coerceStatsNumber,
  unwrapOutlierCodeModeContainer,
  unwrapRegressionCodeModeContainer,
};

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

/** Code Mode pre-split preprocessor for `sqlite_stats_outliers`. */
export function preprocessOutlierCodeModePreSplit(raw: unknown): unknown {
  const unwrapped = unwrapOutlierCodeModeContainer(raw);
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, OUTLIER_SNAKE_ALIAS_MAP);
  normalizeOutlierTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!OUTLIER_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (hasDeepDirtyStatsValue(unwrappedField, true)) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, OUTLIER_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, OUTLIER_ALIAS_MAP);
  return obj;
}

/** Code Mode preprocessor for `sqlite_stats_outliers`. */
export function preprocessOutlierCodeModeInput(raw: unknown): unknown {
  const pre = preprocessOutlierCodeModePreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj = copySafeOwnStatsProps(pre);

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

/** Code Mode pre-split preprocessor for `sqlite_stats_regression`. */
export function preprocessRegressionCodeModePreSplit(raw: unknown): unknown {
  const unwrapped = unwrapRegressionCodeModeContainer(raw);
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, REGRESSION_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (!REGRESSION_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (hasDeepDirtyStatsValue(unwrappedField, true)) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  if ("cols" in preObj) {
    const colsVal = preObj["cols"];
    if (colsVal === null || colsVal === undefined) {
      Reflect.deleteProperty(preObj, "cols");
    } else if (preObj["columns"] === undefined || preObj["columns"] === null) {
      if (hasDeepDirtyStatsValue(colsVal, true)) {
        return INVALID_STATS_INPUT;
      }
      preObj["columns"] = colsVal;
      Reflect.deleteProperty(preObj, "cols");
    }
  }
  if (preObj["columns"] === null) {
    Reflect.deleteProperty(preObj, "columns");
  } else if (hasDeepDirtyStatsValue(preObj["columns"], true)) {
    return INVALID_STATS_INPUT;
  }

  const moved = resolveAliasesMoved(preObj, REGRESSION_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, REGRESSION_ALIAS_MAP);
  return obj;
}

function splitRegressionDottedRefs(obj: Record<string, unknown>): void {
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
    return;
  }
  if (typeof obj["table"] !== "string") return;
  if (isUnsetIdent(obj["xColumn"]) && !isUnsetIdent(obj["yColumn"])) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["xColumn"] = split.column;
    }
  } else if (!isUnsetIdent(obj["xColumn"]) && isUnsetIdent(obj["yColumn"])) {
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
}

/** Code Mode preprocessor for `sqlite_stats_regression`. */
export function preprocessRegressionCodeModeInput(raw: unknown): unknown {
  const pre = preprocessRegressionCodeModePreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj = copySafeOwnStatsProps(pre);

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
    } else if (hasXCol && hasYCol) {
      Reflect.deleteProperty(obj, "columns");
    }
  }

  splitRegressionDottedRefs(obj);
  return obj;
}

export {
  preprocessOutlierCodeModePreSplit as preprocessOutlierPreSplit,
  preprocessOutlierCodeModeInput as preprocessOutlierInput,
  preprocessRegressionCodeModePreSplit as preprocessRegressionPreSplit,
  preprocessRegressionCodeModeInput as preprocessRegressionInput,
};
