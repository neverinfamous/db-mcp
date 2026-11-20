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
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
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

const isInvalidMapKey = (key: unknown): boolean =>
  typeof key === "symbol" ||
  typeof key === "function" ||
  (typeof key === "object" && key !== null) ||
  FORBIDDEN_CORE_OWN_KEYS.has(String(key));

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
 * rejects Symbols, functions, own `__proto__`/`constructor`/`prototype`,
 * cycles (`WeakSet`), sparse arrays, dirty containers, non-plain objects,
 * and `TypedArray`s anywhere EXCEPT inside `percentiles` alias fields or
 * positional percentile slots (`index >= 1` in multi-element root tuples).
 */
export function hasDeepDirtyPercentileValue(
  val: unknown,
  allowTypedArrayAtLeaf = false,
  seen = new WeakSet(),
  isRootTuple = true,
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (isNumericTypedArray(val)) {
    return !(allowTypedArrayAtLeaf && !hasExtraContainerProperties(val, true));
  }
  if (Array.isArray(val) || isSetValue(val)) {
    const isArr = Array.isArray(val);
    if (hasExtraContainerProperties(val, isArr)) return true;
    seen.add(val);
    try {
      if (isArr) {
        for (let i = 0; i < val.length; i++) {
          if (!Object.hasOwn(val, String(i))) return true;
        }
      }
      const arr = isArr ? val : Array.from(val);
      if (
        allowTypedArrayAtLeaf &&
        arr.length === 1 &&
        isNumericTypedArray(arr[0]) &&
        !hasExtraContainerProperties(arr[0], true)
      ) {
        return false;
      }
      if (arr.length === 1 && !allowTypedArrayAtLeaf && isRootTuple) {
        return hasDeepDirtyPercentileValue(arr[0], false, seen, true);
      }
      if (arr.length >= 2 && isRootTuple) {
        for (let i = 0; i < arr.length; i++) {
          if (hasDeepDirtyPercentileValue(arr[i], i >= 1, seen, false)) {
            return true;
          }
        }
        return false;
      }
      for (const item of arr) {
        if (hasDeepDirtyStatsValue(item, true, seen)) return true;
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isMapValue(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const entry of val) {
        if (!Array.isArray(entry) || entry.length !== 2) return true;
        const [k, v] = entry;
        if (isInvalidMapKey(k)) return true;
        const allowTyped =
          typeof k === "string" && PERCENTILE_ARRAY_KEYS.has(k);
        if (
          hasDeepDirtyPercentileValue(v, allowTyped, seen, k === "table")
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    try {
      for (const [k, v] of Object.entries(val)) {
        if (FORBIDDEN_CORE_OWN_KEYS.has(k)) return true;
        const allowTyped = PERCENTILE_ARRAY_KEYS.has(k);
        if (
          hasDeepDirtyPercentileValue(v, allowTyped, seen, k === "table")
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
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

  normalizeWherePolymorphism(obj);
}
