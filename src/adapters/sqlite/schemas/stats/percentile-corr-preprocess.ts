/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set/TypedArray containers, dotted `table.column` shorthands, `columns`
 * 2-element tuple/CSV shorthands, and rejects non-plain objects (`Date`,
 * `RegExp`, `ArrayBuffer`, `TypedArray`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceCorrelationColumnsField,
  coercePercentilesOptional,
  coerceStatsNumber,
  CORRELATION_ALIAS_MAP,
  CORRELATION_SNAKE_ALIAS_MAP,
  isMapValue,
  isNumericTypedArray,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  parseCorrelationColumnsList,
  PERCENTILE_ALIAS_MAP,
  PERCENTILE_SNAKE_ALIAS_MAP,
  splitCommaCorrelationColumns,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";

export {
  coerceCorrelationColumnsField,
  coercePercentilesOptional,
  coerceStatsNumber,
  CORRELATION_ALIAS_MAP,
  parseCorrelationColumnsList,
  PERCENTILE_ALIAS_MAP,
  splitCommaCorrelationColumns,
};

const PERCENTILE_NON_SCALAR_KEYS = new Set([
  "percentiles",
  "percentile",
  "p",
  "pct",
  "pcts",
  "pts",
  "q",
  "quantile",
  "quantiles",
  "conditions",
  "condition",
  "filter",
  "where",
]);

const CORRELATION_NON_SCALAR_KEYS = new Set([
  "columns",
  "cols",
  "conditions",
  "condition",
  "filter",
  "where",
]);

function unwrapPercentileContainer(raw: unknown): unknown {
  if (isNonPlainStatsObject(raw)) {
    return INVALID_STATS_INPUT;
  }
  if (isMapValue(raw)) {
    return Object.fromEntries(raw.entries());
  }
  if (Array.isArray(raw) || isSetValue(raw)) {
    const tupleArr: unknown[] = Array.isArray(raw) ? raw : Array.from(raw);
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isNonPlainStatsObject(single)) return INVALID_STATS_INPUT;
      if (isMapValue(single)) return Object.fromEntries(single.entries());
      if (Array.isArray(single) || isSetValue(single)) {
        return unwrapPercentileContainer(single);
      }
      if (isRecord(single)) return single;
      return { table: single };
    }
    const hasInvalidTupleItem = tupleArr.some((item, idx) => {
      if (idx >= 1 && isNumericTypedArray(item) && !isArrayBuffer(item)) {
        return false;
      }
      return isNonPlainStatsObject(item);
    });
    if (hasInvalidTupleItem) return INVALID_STATS_INPUT;
    return normalizeParams("statsPercentile", tupleArr, "stats");
  }
  return unwrapStatsContainer(raw, "statsPercentile");
}

export function preprocessPercentileInput(raw: unknown): unknown {
  const unwrapped = unwrapPercentileContainer(raw);
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, PERCENTILE_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (!PERCENTILE_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  const moved = resolveAliasesMoved(preObj, PERCENTILE_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, PERCENTILE_ALIAS_MAP);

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

export function preprocessCorrelationPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsCorrelation");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, CORRELATION_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (!CORRELATION_NON_SCALAR_KEYS.has(key)) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  if ("cols" in preObj) {
    const colsVal = preObj["cols"];
    if (colsVal === null || colsVal === undefined) {
      Reflect.deleteProperty(preObj, "cols");
    } else if (preObj["columns"] === undefined || preObj["columns"] === null) {
      preObj["columns"] = colsVal;
      Reflect.deleteProperty(preObj, "cols");
    }
  }
  if (preObj["columns"] === null) {
    Reflect.deleteProperty(preObj, "columns");
  }

  const moved = resolveAliasesMoved(preObj, CORRELATION_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, CORRELATION_ALIAS_MAP);
  return obj;
}

export function preprocessCorrelationInput(raw: unknown): unknown {
  const pre = preprocessCorrelationPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };

  if (obj["columns"] !== undefined) {
    const parsedCols = parseCorrelationColumnsList(obj["columns"]);
    const hasCol1 = !isUnsetIdent(obj["column1"]);
    const hasCol2 = !isUnsetIdent(obj["column2"]);
    if (parsedCols !== null && parsedCols.length === 2) {
      if (!hasCol1) obj["column1"] = parsedCols[0];
      if (!hasCol2) obj["column2"] = parsedCols[1];
      Reflect.deleteProperty(obj, "columns");
    } else if (!hasCol1 || !hasCol2) {
      obj["columns"] = INVALID_STATS_INPUT;
    } else {
      Reflect.deleteProperty(obj, "columns");
    }
  }

  if (isUnsetIdent(obj["table"])) {
    if (typeof obj["column1"] === "string") {
      const split =
        splitDottedRef(obj["column1"]) ??
        splitDottedRef(unquoteIdentifier(obj["column1"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["column1"] = split.column;
      }
    } else if (typeof obj["column2"] === "string") {
      const split =
        splitDottedRef(obj["column2"]) ??
        splitDottedRef(unquoteIdentifier(obj["column2"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["column2"] = split.column;
      }
    }
  } else if (
    typeof obj["table"] === "string" &&
    isUnsetIdent(obj["column1"]) &&
    !isUnsetIdent(obj["column2"])
  ) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column1"] = split.column;
    }
  } else if (
    typeof obj["table"] === "string" &&
    !isUnsetIdent(obj["column1"]) &&
    isUnsetIdent(obj["column2"])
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
      obj["column2"] = obj["column1"];
      obj["column1"] = split.column;
    }
  }

  return obj;
}
