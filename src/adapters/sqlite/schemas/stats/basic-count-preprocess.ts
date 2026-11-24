/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_basic and sqlite_stats_count
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, and rejects non-plain
 * objects (`Date`, `RegExp`, `TypedArray`, `ArrayBuffer`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
export const INVALID_STATS_INPUT = Symbol.for("db-mcp.invalid-stats-input");

const isSetValue = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isMapValue = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

export const isNonPlainStatsObject = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) return false;
  if (
    val instanceof Date ||
    val instanceof RegExp ||
    ArrayBuffer.isView(val) ||
    isArrayBuffer(val)
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object SharedArrayBuffer]"
  );
};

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

export function splitDottedRef(
  raw: string,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}

export function unwrapStatsContainer(
  params: unknown,
  methodName: string,
): unknown {
  if (isNonPlainStatsObject(params)) {
    return INVALID_STATS_INPUT;
  }
  if (isMapValue(params)) {
    return Object.fromEntries(params.entries());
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
      else if (isMapValue(tblVal)) return Object.fromEntries(tblVal.entries());
    } else if (isMapValue(tblVal)) {
      const rest: Record<string, unknown> = { ...params };
      Reflect.deleteProperty(rest, "table");
      return { ...Object.fromEntries(tblVal.entries()), ...rest };
    } else if (Array.isArray(tblVal) || isSetValue(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (
        arr.length >= 3 ||
        (arr.length === 2 && !arr.every((x) => typeof x === "string"))
      ) {
        const unwrapped = unwrapStatsContainer(arr, methodName);
        if (isRecord(unwrapped)) {
          const rest: Record<string, unknown> = { ...params };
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
    if (isNonPlainStatsObject(single)) return INVALID_STATS_INPUT;
    if (isMapValue(single)) return Object.fromEntries(single.entries());
    if (Array.isArray(single) || isSetValue(single)) {
      return unwrapStatsContainer(single, methodName);
    }
    if (isRecord(single)) return single;
    return { table: single };
  }
  if (tupleArr.some(isNonPlainStatsObject)) {
    return INVALID_STATS_INPUT;
  }
  return normalizeParams(methodName, tupleArr, "stats");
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

function promoteAndUnpackStatsContainerFields(
  preObj: Record<string, unknown>,
): void {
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

function normalizeStatsWhereFields(obj: Record<string, unknown>): void {
  if (isNonPlainStatsObject(obj["conditions"])) {
    obj["conditions"] = INVALID_STATS_INPUT;
  }
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in obj)) continue;
    const aliasVal = obj[condAlias];
    if (aliasVal === null || aliasVal === undefined) {
      Reflect.deleteProperty(obj, condAlias);
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = isNonPlainStatsObject(aliasVal)
        ? INVALID_STATS_INPUT
        : aliasVal;
      Reflect.deleteProperty(obj, condAlias);
    }
  }
  if ("where" in obj) {
    const whereVal = obj["where"];
    if (whereVal === null || whereVal === undefined) {
      Reflect.deleteProperty(obj, "where");
    } else if (
      typeof whereVal === "string" &&
      (obj["whereClause"] === undefined || obj["whereClause"] === null)
    ) {
      obj["whereClause"] = whereVal;
      Reflect.deleteProperty(obj, "where");
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = isNonPlainStatsObject(whereVal)
        ? INVALID_STATS_INPUT
        : whereVal;
      Reflect.deleteProperty(obj, "where");
    }
  }
  const rawWhereObj =
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null &&
    !isNonPlainStatsObject(obj["whereClause"])
      ? obj["whereClause"]
      : undefined;
  if (rawWhereObj !== undefined) {
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (
    typeof obj["conditions"] === "string" &&
    (obj["whereClause"] === undefined || obj["whereClause"] === null)
  ) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
  if (
    rawWhereObj !== undefined &&
    (obj["conditions"] === undefined || obj["conditions"] === null)
  ) {
    obj["conditions"] = rawWhereObj;
  }
}

function stripStatsAliasesAndSplitDots(
  obj: Record<string, unknown>,
  splitTableWhenColumnMissing: boolean,
): void {
  // [INVARIANT] Strip leftover blank string aliases when canonical field already
  // holds a non-blank string, while preserving non-string invalid alias types.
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
  normalizeStatsWhereFields(obj);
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

function normalizeStatsInput(
  raw: unknown,
  methodName: "statsBasic" | "statsCount",
  splitTableWhenColumnMissing: boolean,
): unknown {
  const unwrapped = unwrapStatsContainer(raw, methodName);
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }
  const preObj: Record<string, unknown> = { ...unwrapped };
  promoteAndUnpackStatsContainerFields(preObj);
  const moved = resolveAliasesMoved(preObj, STATS_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  stripStatsAliasesAndSplitDots(obj, splitTableWhenColumnMissing);
  return obj;
}

export function preprocessBasicStatsInput(raw: unknown): unknown {
  return normalizeStatsInput(raw, "statsBasic", true);
}

export function preprocessStatsCountInput(raw: unknown): unknown {
  return normalizeStatsInput(raw, "statsCount", false);
}
