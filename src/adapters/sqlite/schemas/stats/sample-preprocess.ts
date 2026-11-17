/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_sample
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, swapped `table`/`sampleSize` or `table`/`method` arguments,
 * dotted `strataColumn` shorthands, and rejects non-plain JS objects.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import {
  isNonPlainStatsObject,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isBlankIdentString,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";

export const SAMPLING_METHOD_MAP: Readonly<Record<string, string>> = {
  random: "random",
  random_sampling: "random",
  systematic: "systematic",
  systematic_sampling: "systematic",
  stratified: "stratified",
  stratified_sampling: "stratified",
  bernoulli: "bernoulli",
  bernoulli_sampling: "bernoulli",
  reservoir: "reservoir",
  reservoir_sampling: "reservoir",
};

export const coerceSamplingMethod = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return rawVal;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const normalized = trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return SAMPLING_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

export const coerceSampleColumnOrSelectAlias = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return rawVal;
  if (isSetValue(rawVal)) {
    const arr = Array.from(rawVal);
    if (arr.some(isNonPlainStatsObject)) return rawVal;
    return arr.length === 1 ? arr[0] : arr;
  }
  if (Array.isArray(rawVal)) {
    if (rawVal.some(isNonPlainStatsObject)) return rawVal;
    return rawVal;
  }
  return rawVal;
};

export const parseSelectColumnsString = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through */
    }
  }
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (hasUnquotedComma) {
    const last = current.trim();
    if (last !== "") parts.push(last);
    return parts;
  }
  return [trimmed];
};

export function splitSampleDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedRef(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

const SAMPLE_SELECT_COL_KEYS = [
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

const SAMPLE_AMBIGUOUS_COL_KEYS = [
  "column",
  "col",
  "columnName",
  "field",
  "targetColumn",
] as const;

const SAMPLE_NON_SCALAR_KEYS = new Set<string>([
  ...SAMPLE_SELECT_COL_KEYS,
  ...SAMPLE_AMBIGUOUS_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const SAMPLE_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  sample_size: "sampleSize",
  max_rows: "maxRows",
  max_results: "maxResults",
  sampling_method: "samplingMethod",
  sample_method: "sampleMethod",
  strata_column: "strataColumn",
  strata_col: "strataCol",
  stratify_by: "stratifyBy",
  group_by: "groupBy",
  group_by_column: "groupByColumn",
  group_column: "groupColumn",
  partition_by: "partitionBy",
  partition_column: "partitionColumn",
  column_name: "columnName",
  target_column: "targetColumn",
  random_seed: "randomSeed",
  rng_seed: "rngSeed",
  select_columns: "selectColumns",
  include_columns: "includeColumns",
  return_columns: "returnColumns",
  column_names: "columnNames",
  select_column: "selectColumn",
  where_clause: "whereClause",
};

export const SAMPLE_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  size: "sampleSize",
  n: "sampleSize",
  count: "sampleSize",
  limit: "sampleSize",
  sample: "sampleSize",
  maxRows: "sampleSize",
  maxResults: "sampleSize",
  samplingMethod: "method",
  sampleMethod: "method",
  type: "method",
  mode: "method",
  strategy: "method",
  algorithm: "method",
  strata: "strataColumn",
  stratum: "strataColumn",
  stratifyBy: "strataColumn",
  groupBy: "strataColumn",
  groupByColumn: "strataColumn",
  groupColumn: "strataColumn",
  partitionBy: "strataColumn",
  partition: "strataColumn",
  partitionColumn: "strataColumn",
  strataCol: "strataColumn",
  ratio: "fraction",
  rate: "fraction",
  probability: "fraction",
  prob: "fraction",
  proportion: "fraction",
  percent: "percentage",
  pct: "percentage",
  randomSeed: "seed",
  rngSeed: "seed",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
};

const NUMERIC_SAMPLE_STRING_RE = /^\s*\d+(?:\.\d+)?\s*$/;

export function preprocessSamplePreSplit(raw: unknown): unknown {
  if (hasDeepDirtyStatsValue(raw, true)) {
    return INVALID_STATS_INPUT;
  }
  const unwrapped = unwrapStatsContainer(raw, "statsSample");
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped) || !isPlainZeroArgObject(unwrapped)) {
    return isRecord(unwrapped) ? INVALID_STATS_INPUT : unwrapped;
  }

  const preObj: Record<string, unknown> = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, SAMPLE_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (!SAMPLE_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (
        unwrappedField === INVALID_STATS_INPUT ||
        hasDeepDirtyStatsValue(unwrappedField, true)
      ) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, SAMPLE_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, SAMPLE_ALIAS_MAP);

  for (const colKey of SAMPLE_AMBIGUOUS_COL_KEYS) {
    if (!(colKey in obj)) continue;
    const rawColVal = coerceSampleColumnOrSelectAlias(obj[colKey]);
    if (rawColVal === INVALID_STATS_INPUT) {
      return INVALID_STATS_INPUT;
    }
    if (rawColVal === undefined) {
      Reflect.deleteProperty(obj, colKey);
      continue;
    }
    const coercedMethod = coerceSamplingMethod(obj["method"]);
    if (
      typeof rawColVal === "string" &&
      isUnsetIdent(obj["strataColumn"]) &&
      (coercedMethod === "stratified" ||
        (!rawColVal.includes(",") && !rawColVal.includes("*")))
    ) {
      obj["strataColumn"] = rawColVal;
      Reflect.deleteProperty(obj, colKey);
    } else if (
      Array.isArray(rawColVal) &&
      rawColVal.length === 1 &&
      typeof rawColVal[0] === "string" &&
      isUnsetIdent(obj["strataColumn"]) &&
      coercedMethod === "stratified"
    ) {
      obj["strataColumn"] = rawColVal[0];
      Reflect.deleteProperty(obj, colKey);
    } else if (
      obj["selectColumns"] === undefined ||
      obj["selectColumns"] === null
    ) {
      obj["selectColumns"] = rawColVal;
      Reflect.deleteProperty(obj, colKey);
    } else if (
      (typeof rawColVal === "string" && isBlankIdentString(rawColVal)) ||
      Object.is(rawColVal, obj["strataColumn"]) ||
      Object.is(rawColVal, obj["selectColumns"])
    ) {
      Reflect.deleteProperty(obj, colKey);
    }
  }

  if (
    (typeof obj["table"] === "number" ||
      typeof obj["table"] === "bigint" ||
      (typeof obj["table"] === "string" &&
        NUMERIC_SAMPLE_STRING_RE.test(obj["table"]))) &&
    typeof obj["sampleSize"] === "string" &&
    !NUMERIC_SAMPLE_STRING_RE.test(obj["sampleSize"])
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["sampleSize"];
    obj["sampleSize"] = tmp;
  }

  const coercedTblMethod = coerceSamplingMethod(obj["table"]);
  const coercedExplicitMethod = coerceSamplingMethod(obj["method"]);
  if (
    typeof obj["table"] === "string" &&
    typeof coercedTblMethod === "string" &&
    coercedTblMethod in SAMPLING_METHOD_MAP &&
    typeof obj["method"] === "string" &&
    !(
      typeof coercedExplicitMethod === "string" &&
      coercedExplicitMethod in SAMPLING_METHOD_MAP
    )
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["method"];
    obj["method"] = tmp;
  }

  if ("selectColumns" in obj) {
    obj["selectColumns"] = coerceSelectColumns(obj["selectColumns"]);
    if (obj["selectColumns"] === undefined) {
      Reflect.deleteProperty(obj, "selectColumns");
    }
  }

  if (
    typeof obj["strataColumn"] === "string" &&
    obj["strataColumn"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "strataColumn");
  }

  for (const nullableKey of [
    "sampleSize",
    "method",
    "fraction",
    "percentage",
    "strataColumn",
    "seed",
    "selectColumns",
    "whereClause",
    "conditions",
  ] as const) {
    if (obj[nullableKey] === null) {
      Reflect.deleteProperty(obj, nullableKey);
    }
  }

  return obj;
}

export function preprocessSampleInput(raw: unknown): unknown {
  const pre = preprocessSamplePreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };

  const isMissingSampleTable = isUnsetIdent(obj["table"]);
  const rawTblStr = typeof obj["table"] === "string" ? obj["table"] : "";
  const isSchemaOnlySampleTable =
    rawTblStr !== "" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(rawTblStr.trim()).trim());
  if (
    (isMissingSampleTable || isSchemaOnlySampleTable) &&
    typeof obj["strataColumn"] === "string"
  ) {
    const splitStrata = splitSampleDottedRef(obj["strataColumn"]);
    if (
      splitStrata !== null &&
      (!isSchemaOnlySampleTable ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitStrata.table.trim()).trim(),
        ))
    ) {
      if (isSchemaOnlySampleTable && isUnsetIdent(obj["schema"])) {
        obj["schema"] = rawTblStr;
      }
      obj["table"] = splitStrata.table;
      obj["strataColumn"] = splitStrata.column;
    }
  }

  return obj;
}
