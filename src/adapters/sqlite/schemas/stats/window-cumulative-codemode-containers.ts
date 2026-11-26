/**
 * Code Mode container unwrapping, alias maps, and positional tuple mapping for
 * `sqlite_window_running_total` / `sqlite_stats_windowRunningTotal` and
 * `sqlite_window_moving_avg` / `sqlite_stats_windowMovingAvg`.
 */

import {
  DECIMAL_NUMBER_REGEX,
  isRecord,
} from "../../../../utils/type-guards.js";
import { copySafeOwnStatsProps } from "./basic-count-direct-preprocess.js";
import { unwrapStatsContainerGeneric } from "./outliers-reg-coercion.js";
import { isSetValue } from "./percentile-corr-coercion.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import {
  ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ROW_NUMBER_SELECT_COL_KEYS,
} from "./window-row-number-coercion.js";

export const CUMULATIVE_COLUMN_CANDIDATE_KEYS = [
  "column",
  "col",
  "columnName",
  "targetColumn",
  "valueColumn",
  "field",
  "sumColumn",
  "totalColumn",
  "avgColumn",
  "averageColumn",
] as const;

export const CUMULATIVE_ORDER_CANDIDATE_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
] as const;

export const CUMULATIVE_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

export const CUMULATIVE_NON_SCALAR_KEYS = new Set<string>([
  ...CUMULATIVE_ORDER_CANDIDATE_KEYS,
  ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ...ROW_NUMBER_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

const CUMULATIVE_OPTIONS_KEY_SET = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "schema",
  "database",
  "db",
  "alias",
  ...CUMULATIVE_COLUMN_CANDIDATE_KEYS,
  "column_name",
  "value_column",
  "target_column",
  "sum_column",
  "total_column",
  "avg_column",
  "average_column",
  ...CUMULATIVE_ORDER_CANDIDATE_KEYS,
  "order_by",
  "sort_by",
  "order_column",
  "sort_column",
  ...CUMULATIVE_DIRECTION_KEYS,
  "order_direction",
  "sort_order",
  ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  "partition_by",
  "partition_column",
  "group_by",
  "group_by_column",
  "group_column",
  ...ROW_NUMBER_SELECT_COL_KEYS,
  "select_columns",
  "include_columns",
  "return_columns",
  "column_names",
  "select_column",
  "limit",
  "n",
  "top",
  "max",
  "count",
  "maxResults",
  "maxRows",
  "max_results",
  "max_rows",
  "offset",
  "pageOffset",
  "skip",
  "page_offset",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
  "windowSize",
  "window_size",
  "window",
  "size",
  "period",
  "periods",
  "span",
  "k",
  "length",
  "preceding",
  "precedingRows",
  "preceding_rows",
  "before",
  "lookback",
  "following",
  "followingRows",
  "following_rows",
  "after",
  "lookahead",
]);

export const WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  sum_column: "sumColumn",
  total_column: "totalColumn",
  avg_column: "avgColumn",
  average_column: "averageColumn",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  partition_by: "partitionBy",
  partition_column: "partitionColumn",
  group_by: "groupBy",
  group_by_column: "groupByColumn",
  group_column: "groupColumn",
  select_columns: "selectColumns",
  include_columns: "includeColumns",
  return_columns: "returnColumns",
  column_names: "columnNames",
  select_column: "selectColumn",
  max_results: "maxResults",
  max_rows: "maxRows",
  page_offset: "pageOffset",
  where_clause: "whereClause",
};

export const WINDOW_RUNNING_TOTAL_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  col: "column",
  columnName: "column",
  targetColumn: "column",
  valueColumn: "column",
  field: "column",
  sumColumn: "column",
  totalColumn: "column",
  avgColumn: "column",
  averageColumn: "column",
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  partition: "partitionBy",
  partitionColumn: "partitionBy",
  groupBy: "partitionBy",
  groupByColumn: "partitionBy",
  groupColumn: "partitionBy",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
  n: "limit",
  top: "limit",
  max: "limit",
  count: "limit",
  maxResults: "limit",
  maxRows: "limit",
  pageOffset: "offset",
  skip: "offset",
};

export const WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  ...WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  window_size: "windowSize",
  preceding_rows: "precedingRows",
  following_rows: "followingRows",
};

export const WINDOW_MOVING_AVG_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  window: "windowSize",
  size: "windowSize",
  period: "windowSize",
  periods: "windowSize",
  span: "windowSize",
  k: "windowSize",
  length: "windowSize",
  precedingRows: "preceding",
  before: "preceding",
  lookback: "preceding",
  followingRows: "following",
  after: "following",
  lookahead: "following",
};

function isCumulativeWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
}

function isCumulativeNumericToken(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return DECIMAL_NUMBER_REGEX.test(s);
  }
  return false;
}

function isCumulativeStringArray(v: unknown): boolean {
  const arr = isSetValue(v) ? Array.from(v) : Array.isArray(v) ? v : null;
  return (
    arr !== null &&
    arr.length > 0 &&
    arr.every((item) => typeof item === "string")
  );
}

function mapCumulativePositionalTuple(
  tupleArr: unknown[],
  hasWindowSize: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (tupleArr[1] !== undefined) out["column"] = tupleArr[1];
  let idx = 2;
  if (hasWindowSize && isCumulativeNumericToken(tupleArr[2])) {
    out["windowSize"] = tupleArr[2];
    idx = 3;
  }
  const nextArg = tupleArr[idx];
  if (nextArg !== undefined) {
    if (isRecord(nextArg)) {
      const keys = Object.keys(nextArg);
      if (keys.some((k) => CUMULATIVE_OPTIONS_KEY_SET.has(k))) {
        Object.assign(out, copySafeOwnStatsProps(nextArg));
        return out;
      }
      out["conditions"] = nextArg;
      return out;
    }
    out["orderBy"] = nextArg;
    idx++;
  }
  for (let i = idx; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isRecord(arg)) {
      const keys = Object.keys(arg);
      if (
        i === tupleArr.length - 1 &&
        keys.some((k) => CUMULATIVE_OPTIONS_KEY_SET.has(k))
      ) {
        Object.assign(out, copySafeOwnStatsProps(arg));
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
      continue;
    }
    if (isCumulativeNumericToken(arg)) {
      if (hasWindowSize && out["windowSize"] === undefined) {
        out["windowSize"] = arg;
      } else if (out["limit"] === undefined) out["limit"] = arg;
      else if (out["offset"] === undefined) out["offset"] = arg;
    } else if (
      typeof arg === "string" &&
      WINDOW_DIRECTION_REGEX.test(
        arg.trim().replace(/^["'`]|["'`]$/g, "").trim(),
      ) &&
      out["direction"] === undefined
    ) {
      out["direction"] = arg;
    } else if (
      isCumulativeStringArray(arg) &&
      out["selectColumns"] === undefined
    ) {
      out["selectColumns"] = arg;
    } else if (
      (Array.isArray(arg) || isCumulativeWhereString(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (typeof arg === "string") {
      if (out["partitionBy"] === undefined) out["partitionBy"] = arg;
      else if (out["selectColumns"] === undefined) out["selectColumns"] = arg;
      else if (out["conditions"] === undefined) out["conditions"] = arg;
    } else if (out["conditions"] === undefined) {
      out["conditions"] = arg;
    }
  }
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `windowRunningTotal` / `windowMovingAvg`. */
export function unwrapCumulativeCodeModeContainer(
  raw: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg",
): unknown {
  return unwrapStatsContainerGeneric(raw, (tupleArr) =>
    mapCumulativePositionalTuple(tupleArr, methodName === "windowMovingAvg"),
  );
}

export function wasCumulativeSelectColumnsSingleString(
  raw: unknown,
  methodName: "windowRunningTotal" | "windowMovingAvg" = "windowRunningTotal",
): boolean {
  const unwrapped = unwrapCumulativeCodeModeContainer(raw, methodName);
  if (!isRecord(unwrapped)) return false;
  for (const key of [
    ...ROW_NUMBER_SELECT_COL_KEYS,
    "select_columns",
    "include_columns",
    "return_columns",
    "column_names",
    "select_column",
  ]) {
    const val = unwrapped[key];
    if (typeof val === "string" && !val.trim().startsWith("[")) {
      return true;
    }
  }
  return false;
}
