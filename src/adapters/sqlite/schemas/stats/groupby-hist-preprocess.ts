/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Map/Set/tuple containers,
 * single-element container wrappers, dotted `table.column` shorthands, and
 * rejects dirty containers, Symbols, own `__proto__`, and non-plain objects.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import {
  isMapValue,
  isSetValue,
  mapCleanMapEntries,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  GROUP_BY_ALIAS_MAP,
  GROUP_BY_SNAKE_ALIAS_MAP,
  HISTOGRAM_ALIAS_MAP,
  HISTOGRAM_SNAKE_ALIAS_MAP,
  coerceGroupByOrderBy,
  coerceGroupByOrderOrDirection,
  coerceGroupByValueCol,
  coerceStatsNumber,
  coerceStatsOrderDirection,
  isBlankIdentString,
  isUnsetIdent,
  statsNullOrBlankToUndefined,
} from "./groupby-hist-coercion.js";

export {
  GROUP_BY_ALIAS_MAP,
  HISTOGRAM_ALIAS_MAP,
  coerceGroupByOrderBy,
  coerceGroupByOrderOrDirection,
  coerceGroupByValueCol,
  coerceStatsNumber,
  coerceStatsOrderDirection,
  statsNullOrBlankToUndefined,
};

function mapSimplePositionalTuple(
  tupleArr: unknown[],
  methodName: "statsGroupBy" | "statsHistogram",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (methodName === "statsHistogram") {
    if (tupleArr.length === 2) {
      if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
      const arg0 = tupleArr[0];
      const arg1 = tupleArr[1];
      const isBucketArg =
        typeof arg1 === "number" ||
        typeof arg1 === "bigint" ||
        (typeof arg1 === "string" && /^\s*\d+\s*$/.test(arg1));
      if (typeof arg0 === "string" && arg0.includes(".") && isBucketArg) {
        out["buckets"] = arg1;
      } else if (arg1 !== undefined) {
        out["column"] = arg1;
      }
      return out;
    }
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
    if (tupleArr[2] !== undefined) out["buckets"] = tupleArr[2];
    if (tupleArr[3] !== undefined) out["conditions"] = tupleArr[3];
    return out;
  }
  if (tupleArr.length === 2) {
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["groupByColumn"] = tupleArr[1];
    return out;
  }
  if (tupleArr.length === 3) {
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["valueColumn"] = tupleArr[1];
    if (tupleArr[2] !== undefined) out["groupByColumn"] = tupleArr[2];
    return out;
  }
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["valueColumn"] = tupleArr[1];
  if (tupleArr[2] !== undefined) out["groupByColumn"] = tupleArr[2];
  if (tupleArr[3] !== undefined) out["stat"] = tupleArr[3];
  if (tupleArr[4] !== undefined) out["conditions"] = tupleArr[4];
  return out;
}

function unwrapGroupByHistCodeModeContainer(
  params: unknown,
  methodName: "statsGroupBy" | "statsHistogram",
): unknown {
  if (hasDeepDirtyStatsValue(params, true)) {
    return INVALID_STATS_INPUT;
  }
  if (isMapValue(params)) {
    return mapCleanMapEntries(params);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetValue(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params) && "table" in params) {
    const tblVal = params["table"];
    const restKeys = Object.keys(params).filter((k) => k !== "table");
    if (restKeys.length === 0) {
      if (Array.isArray(tblVal)) tupleArr = tblVal;
      else if (isSetValue(tblVal)) tupleArr = Array.from(tblVal);
      else if (isMapValue(tblVal)) return mapCleanMapEntries(tblVal);
    } else if (isMapValue(tblVal)) {
      const rest = copySafeOwnStatsProps(params);
      Reflect.deleteProperty(rest, "table");
      return { ...mapCleanMapEntries(tblVal), ...rest };
    } else if (Array.isArray(tblVal) || isSetValue(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (
        arr.length >= 3 ||
        (arr.length === 2 && !arr.every((x) => typeof x === "string"))
      ) {
        const unwrapped = unwrapGroupByHistCodeModeContainer(arr, methodName);
        if (isRecord(unwrapped)) {
          const rest = copySafeOwnStatsProps(params);
          Reflect.deleteProperty(rest, "table");
          return { ...unwrapped, ...rest };
        }
      }
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapValue(single)) return mapCleanMapEntries(single);
    if (Array.isArray(single) || isSetValue(single)) {
      return unwrapGroupByHistCodeModeContainer(single, methodName);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapSimplePositionalTuple(tupleArr, methodName);
}

function moveSnakeAliases(
  preObj: Record<string, unknown>,
  snakeMap: Readonly<Record<string, string>>,
): void {
  for (const [snakeKey, camelKey] of Object.entries(snakeMap)) {
    if (!(snakeKey in preObj)) continue;
    const snakeVal = preObj[snakeKey];
    const camelVal = preObj[camelKey];
    if (
      snakeVal !== undefined &&
      (camelVal === undefined ||
        (camelVal === null && snakeVal !== null) ||
        (typeof camelVal === "string" &&
          isBlankIdentString(camelVal) &&
          snakeVal !== null))
    ) {
      preObj[camelKey] = snakeVal;
    } else if (
      snakeVal !== undefined &&
      snakeVal !== null &&
      typeof snakeVal !== "string"
    ) {
      preObj[camelKey] = snakeVal;
    }
    Reflect.deleteProperty(preObj, snakeKey);
  }
}

function unpackTwoElementTableTuple(preObj: Record<string, unknown>): void {
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    preObj["schema"] === undefined &&
    preObj["database"] === undefined &&
    preObj["db"] === undefined &&
    preObj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const u0 = unquoteIdentifier(unpackedTbl[0].trim()).trim().toLowerCase();
    const u1 = unquoteIdentifier(unpackedTbl[1].trim()).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      preObj["schema"] = unpackedTbl[1];
      preObj["table"] = unpackedTbl[0];
    } else {
      preObj["schema"] = unpackedTbl[0];
      preObj["table"] = unpackedTbl[1];
    }
  }
}

function cleanupBlankAliasesAndNormalizeWhere(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  // [INVARIANT] Strip leftover blank/null aliases when canonical holds a non-blank value,
  // preserving non-string invalid alias types and standalone blank `schema` values.
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    const aliasVal = obj[aliasKey];
    const canonicalVal = obj[canonicalKey];
    const canonicalHasValue =
      canonicalVal !== undefined &&
      canonicalVal !== null &&
      !(typeof canonicalVal === "string" && isBlankIdentString(canonicalVal));
    if (
      aliasVal === null ||
      (typeof aliasVal === "string" &&
        isBlankIdentString(aliasVal) &&
        canonicalHasValue)
    ) {
      Reflect.deleteProperty(obj, aliasKey);
    }
  }
  normalizeWherePolymorphism(obj);
}

/** Code Mode preprocessor for `sqlite_stats_group_by`. */
export function preprocessGroupByStatsCodeModeInput(raw: unknown): unknown {
  const unwrapped = unwrapGroupByHistCodeModeContainer(raw, "statsGroupBy");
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
  moveSnakeAliases(preObj, GROUP_BY_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (
      key !== "conditions" &&
      key !== "condition" &&
      key !== "filter" &&
      key !== "where"
    ) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  for (const polyKey of ["sort", "order"] as const) {
    if (typeof preObj[polyKey] !== "string") continue;
    const dirToken = coerceStatsOrderDirection(preObj[polyKey]);
    if (dirToken === "asc" || dirToken === "desc") {
      if (
        isUnsetIdent(preObj["orderDirection"]) &&
        isUnsetIdent(preObj["direction"]) &&
        isUnsetIdent(preObj["sortOrder"]) &&
        isUnsetIdent(preObj["dir"])
      ) {
        preObj["orderDirection"] = dirToken;
        Reflect.deleteProperty(preObj, polyKey);
      }
      continue;
    }
    const orderToken = coerceGroupByOrderBy(preObj[polyKey]);
    if (
      (orderToken === "value" || orderToken === "group") &&
      isUnsetIdent(preObj["orderBy"]) &&
      isUnsetIdent(preObj["sortBy"])
    ) {
      preObj["orderBy"] = orderToken;
      Reflect.deleteProperty(preObj, polyKey);
    }
  }

  const moved = resolveAliasesMoved(preObj, GROUP_BY_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, GROUP_BY_ALIAS_MAP);
  return obj;
}

/** Code Mode preprocessor for `sqlite_stats_histogram`. */
export function preprocessHistogramCodeModeInput(raw: unknown): unknown {
  const unwrapped = unwrapGroupByHistCodeModeContainer(raw, "statsHistogram");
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
  moveSnakeAliases(preObj, HISTOGRAM_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (
      key !== "conditions" &&
      key !== "condition" &&
      key !== "filter" &&
      key !== "where"
    ) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  const moved = resolveAliasesMoved(preObj, HISTOGRAM_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, HISTOGRAM_ALIAS_MAP);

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

export {
  preprocessGroupByStatsCodeModeInput as preprocessGroupByStatsInput,
  preprocessHistogramCodeModeInput as preprocessHistogramInput,
};
