/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Map/Set/tuple containers,
 * single-element container wrappers, dotted `table.column` shorthands, CSV/JSON
 * `selectColumns`, and rejects dirty containers, Symbols, own `__proto__`, and
 * non-plain objects.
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
  isMapValue,
  isSetValue,
  mapCleanMapEntries,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isBlankIdentString,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  mapTopNDistinctPositionalTuple,
} from "./topn-distinct-coercion.js";

export {
  DISTINCT_ALIAS_MAP,
  DISTINCT_SNAKE_ALIAS_MAP,
  TOP_N_ALIAS_MAP,
  TOP_N_SNAKE_ALIAS_MAP,
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
};

const COLUMN_CANDIDATE_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

const TOP_N_SELECT_COL_KEYS = [
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
] as const;

const TOP_N_NON_SCALAR_KEYS = new Set<string>([
  ...TOP_N_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

const DISTINCT_NON_SCALAR_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

function unwrapTopNDistinctCodeModeContainer(
  params: unknown,
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency",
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
        const unwrapped = unwrapTopNDistinctCodeModeContainer(arr, methodName);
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
      return unwrapTopNDistinctCodeModeContainer(single, methodName);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapTopNDistinctPositionalTuple(tupleArr, methodName);
}

function normalizeTwoElementTableField(preObj: Record<string, unknown>): void {
  const hasExplicitColumn = COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitColumn) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  // [INVARIANT] When column is omitted, a 2-element string tuple on `table`
  // (e.g., `["sales", "price"]`) represents `[table, column]` (or `[schema, table.col]`),
  // so combine into a dotted string for subsequent `table.column` splitting.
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

function normalizeSingleColStatCodeMode(
  raw: unknown,
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency",
  snakeMap: Readonly<Record<string, string>>,
  aliasMap: Readonly<Record<string, string>>,
  nonScalarKeys: ReadonlySet<string>,
): unknown {
  const unwrapped = unwrapTopNDistinctCodeModeContainer(raw, methodName);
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
  moveSnakeAliases(preObj, snakeMap);
  normalizeTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!nonScalarKeys.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (hasDeepDirtyStatsValue(unwrappedField, true)) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, aliasMap);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAliasesAndNormalizeWhere(obj, aliasMap);

  // Clean up null/blank selectColumns aliases when canonical selectColumns is populated
  if (methodName === "statsTopN") {
    const selVal = obj["selectColumns"];
    const hasCanonicalSel =
      selVal !== undefined &&
      selVal !== null &&
      !(typeof selVal === "string" && isBlankIdentString(selVal)) &&
      !(Array.isArray(selVal) && selVal.length === 0);
    if (hasCanonicalSel) {
      for (const aliasKey of TOP_N_SELECT_COL_KEYS) {
        if (aliasKey === "selectColumns") continue;
        const aliasVal = obj[aliasKey];
        if (
          aliasVal === null ||
          (typeof aliasVal === "string" && isBlankIdentString(aliasVal))
        ) {
          Reflect.deleteProperty(obj, aliasKey);
        }
      }
    }
  }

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

/** Code Mode preprocessor for `sqlite_stats_top_n`. */
export function preprocessTopNCodeModeInput(raw: unknown): unknown {
  return normalizeSingleColStatCodeMode(
    raw,
    "statsTopN",
    TOP_N_SNAKE_ALIAS_MAP,
    TOP_N_ALIAS_MAP,
    TOP_N_NON_SCALAR_KEYS,
  );
}

/** Code Mode preprocessor for `sqlite_stats_distinct`. */
export function preprocessDistinctCodeModeInput(raw: unknown): unknown {
  return normalizeSingleColStatCodeMode(
    raw,
    "statsDistinct",
    DISTINCT_SNAKE_ALIAS_MAP,
    DISTINCT_ALIAS_MAP,
    DISTINCT_NON_SCALAR_KEYS,
  );
}

/** Code Mode preprocessor for `sqlite_stats_frequency`. */
export function preprocessFrequencyCodeModeInput(raw: unknown): unknown {
  return normalizeSingleColStatCodeMode(
    raw,
    "statsFrequency",
    DISTINCT_SNAKE_ALIAS_MAP,
    DISTINCT_ALIAS_MAP,
    DISTINCT_NON_SCALAR_KEYS,
  );
}
