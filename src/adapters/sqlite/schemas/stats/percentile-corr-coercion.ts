/**
 * Code Mode Coercion Helpers & Alias Maps for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Cycle-free Code Mode coercion utilities (no imports from `codemode/` or `tools/`).
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
} from "./basic-count-direct-preprocess.js";
import {
  isMapValue,
  isSetValue,
} from "./basic-count-codemode-preprocess.js";
import {
  coerceStatsNumber,
  isBlankIdentString,
  isUnsetIdent,
} from "./groupby-hist-coercion.js";

export {
  coerceStatsNumber,
  isBlankIdentString,
  isMapValue,
  isSetValue,
  isUnsetIdent,
};

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const PERCENTILE_ARRAY_KEYS = new Set([
  "percentiles",
  "percentile",
  "p",
  "pct",
  "pcts",
  "pts",
  "q",
  "quantile",
  "quantiles",
]);

const hasOwnProto = (val: object): boolean =>
  Object.hasOwn(val, "__proto__") ||
  Object.getOwnPropertyNames(val).includes("__proto__");

const isInvalidMapKey = (key: unknown): boolean =>
  typeof key === "symbol" ||
  typeof key === "function" ||
  (typeof key === "object" && key !== null) ||
  key === "__proto__";

const isIterableObject = (v: object): v is Iterable<unknown> =>
  Symbol.iterator in v && typeof v[Symbol.iterator] === "function";

export const isNumericTypedArray = (
  val: unknown,
): val is object & Iterable<unknown> => {
  if (typeof val !== "object" || val === null) return false;
  const tag = Object.prototype.toString.call(val);
  if (
    (ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      tag !== "[object DataView]") ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  ) {
    return isIterableObject(val);
  }
  return false;
};

/**
 * Dirty-value guard for `sqlite_stats_percentile` Code Mode inputs:
 * rejects Symbols, functions, own `__proto__`, dirty containers, non-plain objects,
 * and `TypedArray`s anywhere EXCEPT inside `percentiles` alias fields or positional
 * percentile slots (`index >= 1` in multi-element tuples).
 */
export function hasDeepDirtyPercentileValue(
  val: unknown,
  allowTypedArrayAtLeaf = false,
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (isNumericTypedArray(val)) {
    return !(allowTypedArrayAtLeaf && !hasExtraContainerProperties(val, true));
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    if (
      allowTypedArrayAtLeaf &&
      val.length === 1 &&
      isNumericTypedArray(val[0]) &&
      !hasExtraContainerProperties(val[0], true)
    ) {
      return false;
    }
    if (val.length === 1 && !allowTypedArrayAtLeaf) {
      return hasDeepDirtyPercentileValue(val[0], false);
    }
    if (val.length >= 2 && !allowTypedArrayAtLeaf) {
      return val.some((item, idx) =>
        hasDeepDirtyPercentileValue(item, idx >= 1),
      );
    }
    return val.some((item) => hasDeepDirtyStatsValue(item, true));
  }
  if (isSetValue(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    const arr = Array.from(val);
    if (arr.length === 1 && !allowTypedArrayAtLeaf) {
      return hasDeepDirtyPercentileValue(arr[0], false);
    }
    if (arr.length >= 2 && !allowTypedArrayAtLeaf) {
      return arr.some((item, idx) =>
        hasDeepDirtyPercentileValue(item, idx >= 1),
      );
    }
    return arr.some((item) => hasDeepDirtyStatsValue(item, true));
  }
  if (isMapValue(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) return true;
      const [k, v] = entry;
      if (isInvalidMapKey(k)) return true;
      const allowTyped =
        typeof k === "string" && PERCENTILE_ARRAY_KEYS.has(k);
      if (hasDeepDirtyPercentileValue(v, allowTyped)) return true;
    }
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    for (const [k, v] of Object.entries(val)) {
      const allowTyped = PERCENTILE_ARRAY_KEYS.has(k);
      if (hasDeepDirtyPercentileValue(v, allowTyped)) return true;
    }
    return false;
  }
  return true;
}

export function splitCommaCorrelationColumns(trimmed: string): string[] | null {
  const parts: string[] = [];
  let cur = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      cur += ch;
      if (ch === quoteChar) {
        if (i + 1 < trimmed.length && trimmed[i + 1] === quoteChar) {
          cur += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      } else if (quoteChar === "[" && ch === "]") {
        quoteChar = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      cur += ch;
    } else if (ch === ",") {
      const part = cur.trim();
      if (part !== "") parts.push(part);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = cur.trim();
  if (last !== "") parts.push(last);
  return parts.length >= 2 ? parts : null;
}

export function parseCorrelationColumnsList(rawCols: unknown): string[] | null {
  if (isSetValue(rawCols)) {
    const arr = Array.from(rawCols);
    return arr.every((c): c is string => typeof c === "string") ? arr : null;
  }
  if (Array.isArray(rawCols)) {
    return rawCols.every((c): c is string => typeof c === "string")
      ? rawCols
      : null;
  }
  if (typeof rawCols === "string") {
    const trimmed = rawCols.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((c): c is string => typeof c === "string")
        ) {
          return parsed;
        }
      } catch {
        /* fall through */
      }
    }
    if (trimmed.includes(",")) {
      return splitCommaCorrelationColumns(trimmed);
    }
  }
  return null;
}

export const coerceCorrelationColumnsField = (val: unknown): unknown => {
  if (val === undefined || val === null) return undefined;
  if (isSetValue(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const parsed = parseCorrelationColumnsList(trimmed);
    if (parsed !== null) return parsed;
    return [trimmed];
  }
  return val;
};

export const coercePercentilesOptional = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  let val = rawVal;
  if (
    Array.isArray(val) &&
    val.length === 1 &&
    (Array.isArray(val[0]) || isSetValue(val[0]) || isNumericTypedArray(val[0]))
  ) {
    val = val[0];
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return [Object.is(val, -0) ? 0 : val];
  }
  if (typeof val === "bigint" && val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
    const num = Number(val);
    return [Object.is(num, -0) ? 0 : num];
  }
  if (isSetValue(val)) {
    return Array.from(val);
  }
  if (isNumericTypedArray(val)) {
    if (val instanceof Uint8Array) {
      const text = new TextDecoder().decode(val).trim();
      if (text.startsWith("[") && text.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(text);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          /* fall through to byte array */
        }
      }
    }
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("[") || trimmed.endsWith("]")) {
      if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
        return val;
      }
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        const inner = trimmed.slice(1, -1).trim();
        if (inner === "") return [];
        return inner
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
    const unquotedSingle = trimmed.replace(/^["'`]+|["'`]+$/g, "").trim();
    if (unquotedSingle === "") return undefined;
    if (!/^0[xbo]/i.test(unquotedSingle)) {
      const num = Number(unquotedSingle);
      if (Number.isFinite(num)) {
        return [Object.is(num, -0) ? 0 : num];
      }
    }
  }
  return val;
};

export const PERCENTILE_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
};

export const CORRELATION_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  where_clause: "whereClause",
  column_1: "column1",
  col_1: "col1",
  column_name_1: "columnName1",
  column1_name: "column1Name",
  field_1: "field1",
  target_column_1: "targetColumn1",
  x_column: "xColumn",
  x_column_name: "xColumnName",
  column_x: "columnX",
  col_x: "colX",
  column_2: "column2",
  col_2: "col2",
  column_name_2: "columnName2",
  column2_name: "column2Name",
  field_2: "field2",
  target_column_2: "targetColumn2",
  y_column: "yColumn",
  y_column_name: "yColumnName",
  column_y: "columnY",
  col_y: "colY",
};

export const PERCENTILE_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  percentile: "percentiles",
  p: "percentiles",
  pct: "percentiles",
  pcts: "percentiles",
  pts: "percentiles",
  q: "percentiles",
  quantile: "percentiles",
  quantiles: "percentiles",
};

export const CORRELATION_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  col1: "column1",
  columnName1: "column1",
  column1Name: "column1",
  field1: "column1",
  targetColumn1: "column1",
  xColumn: "column1",
  xColumnName: "column1",
  columnX: "column1",
  colX: "column1",
  x: "column1",
  col2: "column2",
  columnName2: "column2",
  column2Name: "column2",
  field2: "column2",
  targetColumn2: "column2",
  yColumn: "column2",
  yColumnName: "column2",
  columnY: "column2",
  colY: "column2",
  y: "column2",
};

export function moveSnakeAliases(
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

export function unpackTwoElementTableTuple(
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

export function cleanupBlankAliasesAndNormalizeWhere(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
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

  for (const condKey of ["conditions", "condition", "filter", "where"] as const) {
    if (condKey in obj && hasDeepDirtyStatsValue(obj[condKey], true)) {
      obj[condKey] = INVALID_STATS_INPUT;
    }
  }
  normalizeWherePolymorphism(obj);
}
