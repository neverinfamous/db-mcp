/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Map/Set/TypedArray/tuple
 * containers, dotted `table.column` shorthands, `columns` 2-element tuple/CSV
 * shorthands, and rejects dirty containers, Symbols, own `__proto__`, and
 * non-plain objects (`Date`, `RegExp`, `ArrayBuffer`, `DataView`).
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
import {
  mapCleanMapEntries,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceCorrelationColumnsField,
  coercePercentilesOptional,
  coerceStatsNumber,
  CORRELATION_ALIAS_MAP,
  CORRELATION_SNAKE_ALIAS_MAP,
  hasDeepDirtyPercentileValue,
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

const isNumericPctToken = (v: unknown): boolean =>
  (typeof v === "number" && Number.isFinite(v)) ||
  (typeof v === "bigint" && v >= 0n && v <= 100n) ||
  (typeof v === "string" &&
    v.trim() !== "" &&
    !/^0[xbo]/i.test(v.trim()) &&
    Number.isFinite(Number(v.trim())));

function mapPercentilePositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  if (tupleArr.length === 2) {
    const arg0 = tupleArr[0];
    const arg1 = tupleArr[1];
    const isPctLike =
      isNumericPctToken(arg1) ||
      Array.isArray(arg1) ||
      isSetValue(arg1) ||
      isNumericTypedArray(arg1) ||
      (typeof arg1 === "string" && arg1.trim().startsWith("["));
    if (typeof arg0 === "string" && arg0.includes(".") && isPctLike) {
      return { table: arg0, percentiles: arg1 };
    }
    const out: Record<string, unknown> = {};
    if (arg0 !== undefined) out["table"] = arg0;
    if (arg1 !== undefined) out["column"] = arg1;
    return out;
  }

  if (
    tupleArr.length >= 4 &&
    typeof tupleArr[0] === "string" &&
    typeof tupleArr[1] === "string" &&
    isNumericPctToken(tupleArr[2]) &&
    isNumericPctToken(tupleArr[3])
  ) {
    const pcts: unknown[] = [];
    let idx = 2;
    while (idx < tupleArr.length && isNumericPctToken(tupleArr[idx])) {
      pcts.push(tupleArr[idx]);
      idx++;
    }
    const res: Record<string, unknown> = {
      table: tupleArr[0],
      column: tupleArr[1],
      percentiles: pcts,
    };
    if (idx < tupleArr.length) {
      res["conditions"] = tupleArr[idx];
    }
    return res;
  }

  const arg2 = tupleArr[2];
  if (
    isRecord(arg2) ||
    (typeof arg2 === "string" && /[=<>!]/.test(arg2))
  ) {
    const out: Record<string, unknown> = {};
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
    out["conditions"] = arg2;
    if (tupleArr[3] !== undefined) out["percentiles"] = tupleArr[3];
    return out;
  }

  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
  if (arg2 !== undefined) out["percentiles"] = arg2;
  if (tupleArr[3] !== undefined) out["conditions"] = tupleArr[3];
  return out;
}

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

function mapCorrelationPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  if (tupleArr.length === 2) {
    if (isTwoColTupleOrCsv(tupleArr[0])) {
      const arg1 = tupleArr[1];
      if (typeof arg1 === "string" && !/[=<>!]/.test(arg1)) {
        return { columns: tupleArr[0], table: arg1 };
      }
      return {
        columns: tupleArr[0],
        ...(arg1 !== undefined ? { conditions: arg1 } : {}),
      };
    }
    if (isTwoColTupleOrCsv(tupleArr[1])) {
      return {
        ...(tupleArr[0] !== undefined ? { table: tupleArr[0] } : {}),
        columns: tupleArr[1],
      };
    }
    const out: Record<string, unknown> = {};
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["column1"] = tupleArr[1];
    return out;
  }

  if (isTwoColTupleOrCsv(tupleArr[1])) {
    const out: Record<string, unknown> = {};
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    out["columns"] = tupleArr[1];
    if (tupleArr[2] !== undefined) out["conditions"] = tupleArr[2];
    return out;
  }

  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column1"] = tupleArr[1];
  if (tupleArr[2] !== undefined) out["column2"] = tupleArr[2];
  if (tupleArr[3] !== undefined) out["conditions"] = tupleArr[3];
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `sqlite_stats_percentile`. */
export function unwrapPercentileCodeModeContainer(raw: unknown): unknown {
  if (hasDeepDirtyPercentileValue(raw, false)) {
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
        const unwrapped = unwrapPercentileCodeModeContainer(arr);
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
      return unwrapPercentileCodeModeContainer(single);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapPercentilePositionalTuple(tupleArr);
}

/** Unwrap Code Mode Map/Set/Array containers for `sqlite_stats_correlation`. */
export function unwrapCorrelationCodeModeContainer(raw: unknown): unknown {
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
        const unwrapped = unwrapCorrelationCodeModeContainer(arr);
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
      return unwrapCorrelationCodeModeContainer(single);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapCorrelationPositionalTuple(tupleArr);
}

/** Code Mode preprocessor for `sqlite_stats_percentile`. */
export function preprocessPercentileCodeModeInput(raw: unknown): unknown {
  const unwrapped = unwrapPercentileCodeModeContainer(raw);
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyPercentileValue(unwrapped, false)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj = copySafeOwnStatsProps(unwrapped);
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
  const obj = copySafeOwnStatsProps(moved);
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

/** Code Mode pre-split preprocessor for `sqlite_stats_correlation`. */
export function preprocessCorrelationCodeModePreSplit(raw: unknown): unknown {
  const unwrapped = unwrapCorrelationCodeModeContainer(raw);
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
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, CORRELATION_ALIAS_MAP);
  return obj;
}

/** Code Mode preprocessor for `sqlite_stats_correlation`. */
export function preprocessCorrelationCodeModeInput(raw: unknown): unknown {
  const pre = preprocessCorrelationCodeModePreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj = copySafeOwnStatsProps(pre);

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

export {
  preprocessPercentileCodeModeInput as preprocessPercentileInput,
  preprocessCorrelationCodeModePreSplit as preprocessCorrelationPreSplit,
  preprocessCorrelationCodeModeInput as preprocessCorrelationInput,
};
