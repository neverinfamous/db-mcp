/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_basic and sqlite_stats_count
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Map/Set/tuple containers,
 * single-element container wrappers, dotted `table.column` shorthands, and
 * rejects dirty containers, Symbols, own `__proto__`, and non-plain objects.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

export const isSetValue = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

export const isMapValue = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

export const unwrapSingleStatsValue = (v: unknown): unknown => {
  if (isSetValue(v)) {
    const arr = Array.from(v);
    return arr.length === 1 ? arr[0] : v;
  }
  if (Array.isArray(v) && v.length === 1) {
    return v[0];
  }
  return v;
};

export const statsNullToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleStatsValue(v);
  return unwrapped === null ? undefined : unwrapped;
};

export const coerceCountColumn = (val: unknown): unknown => {
  const unwrapped = unwrapSingleStatsValue(val);
  if (unwrapped === null) return undefined;
  if (unwrapped === 1 || unwrapped === 1n) return "1";
  if (
    typeof unwrapped === "bigint" &&
    unwrapped >= MIN_SAFE_BIG &&
    unwrapped <= MAX_SAFE_BIG
  ) {
    return unwrapped;
  }
  return unwrapped;
};

export const coerceStatsBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
  }
  return val;
};

export function mapCleanMapEntries(
  mapVal: Map<unknown, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal.entries()) {
    const key = typeof k === "string" ? k : String(k);
    if (key !== "__proto__") {
      Object.defineProperty(out, key, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

function mapSimplePositionalTuple(
  tupleArr: unknown[],
  methodName: "statsBasic" | "statsCount",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (methodName === "statsBasic") {
    if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
    if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
    if (tupleArr[2] !== undefined) out["conditions"] = tupleArr[2];
    return out;
  }
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
  if (tupleArr[2] !== undefined) out["distinct"] = tupleArr[2];
  if (tupleArr[3] !== undefined) out["conditions"] = tupleArr[3];
  return out;
}

function unwrapStatsCodeModeContainer(
  params: unknown,
  methodName: "statsBasic" | "statsCount",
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
        const unwrapped = unwrapStatsCodeModeContainer(arr, methodName);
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
      return unwrapStatsCodeModeContainer(single, methodName);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapSimplePositionalTuple(tupleArr, methodName);
}

const SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
};

const STATS_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const SCALAR_STATS_KEYS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "schema",
  "database",
  "db",
  "alias",
  "distinct",
  "whereClause",
] as const;

function promoteStatsSnakeAliases(preObj: Record<string, unknown>): void {
  for (const [snakeKey, camelKey] of Object.entries(SNAKE_ALIAS_MAP)) {
    if (!(snakeKey in preObj)) continue;
    const snakeVal = preObj[snakeKey];
    const camelVal = preObj[camelKey];
    if (
      snakeVal !== undefined &&
      (camelVal === undefined ||
        (camelVal === null && snakeVal !== null) ||
        (typeof camelVal === "string" &&
          camelVal.trim() === "" &&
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

function unpackCodeModeTableTupleAndScalars(
  preObj: Record<string, unknown>,
): void {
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
    preObj["schema"] = unpackedTbl[0];
    preObj["table"] = unpackedTbl[1];
  }
  for (const key of SCALAR_STATS_KEYS) {
    if (key in preObj) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }
}

function cleanupBlankAndSplitStatsRefs(
  obj: Record<string, unknown>,
  splitTableWhenColumnMissing: boolean,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(STATS_ALIAS_MAP)) {
    const aliasVal = obj[aliasKey];
    const canonicalVal = obj[canonicalKey];
    if (
      aliasVal === null ||
      (typeof aliasVal === "string" &&
        aliasVal.trim() === "" &&
        typeof canonicalVal === "string" &&
        canonicalVal.trim() !== "")
    ) {
      Reflect.deleteProperty(obj, aliasKey);
    }
  }
  normalizeWherePolymorphism(obj);
  const isUnsetIdent = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "");
  if (
    splitTableWhenColumnMissing &&
    typeof obj["table"] === "string" &&
    isUnsetIdent(obj["column"])
  ) {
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
}

function normalizeStatsCodeModeInput(
  raw: unknown,
  methodName: "statsBasic" | "statsCount",
  splitTableWhenColumnMissing: boolean,
): unknown {
  const unwrapped = unwrapStatsCodeModeContainer(raw, methodName);
  if (unwrapped === INVALID_STATS_INPUT || hasDeepDirtyStatsValue(unwrapped, true)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }
  const preObj = copySafeOwnStatsProps(unwrapped);
  promoteStatsSnakeAliases(preObj);
  unpackCodeModeTableTupleAndScalars(preObj);
  const moved = resolveAliasesMoved(preObj, STATS_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
  cleanupBlankAndSplitStatsRefs(obj, splitTableWhenColumnMissing);
  return obj;
}

/** Code Mode preprocessor for `sqlite_stats_basic`. */
export function preprocessBasicStatsCodeModeInput(raw: unknown): unknown {
  return normalizeStatsCodeModeInput(raw, "statsBasic", true);
}

/** Code Mode preprocessor for `sqlite_stats_count`. */
export function preprocessStatsCountCodeModeInput(raw: unknown): unknown {
  return normalizeStatsCodeModeInput(raw, "statsCount", false);
}
