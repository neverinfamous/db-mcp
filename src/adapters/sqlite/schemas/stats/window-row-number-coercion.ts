/**
 * Code Mode alias maps, clause coercers, and positional container unwrapping
 * for `sqlite_window_row_number` / `sqlite_stats_windowRowNumber`.
 * Isolated from `src/codemode/` to prevent ESM circular dependencies.
 */

import { DECIMAL_NUMBER_REGEX, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import { normalizeWindowClauseList } from "./helpers.js";
import { unwrapStatsContainerGeneric } from "./outliers-reg-coercion.js";
import { isSetValue } from "./percentile-corr-coercion.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";

export const ROW_NUMBER_ORDER_CANDIDATE_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
  "column",
  "col",
  "columnName",
  "field",
] as const;

export const ROW_NUMBER_PARTITION_CANDIDATE_KEYS = [
  "partitionBy",
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
] as const;

export const ROW_NUMBER_SELECT_COL_KEYS = [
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

export const ROW_NUMBER_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

export const ROW_NUMBER_NON_SCALAR_KEYS = new Set<string>([
  ...ROW_NUMBER_ORDER_CANDIDATE_KEYS,
  ...ROW_NUMBER_PARTITION_CANDIDATE_KEYS,
  ...ROW_NUMBER_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

const ROW_NUMBER_OPTIONS_KEY_SET = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "schema",
  "database",
  "db",
  "alias",
  ...ROW_NUMBER_ORDER_CANDIDATE_KEYS,
  "order_by",
  "sort_by",
  "order_column",
  "sort_column",
  "column_name",
  ...ROW_NUMBER_DIRECTION_KEYS,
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
]);

export const WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  table_name: "tableName",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  column_name: "columnName",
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

export const WINDOW_ROW_NUMBER_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  column: "orderBy",
  col: "orderBy",
  columnName: "orderBy",
  field: "orderBy",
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

export const coerceWindowClauseField = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (hasDeepDirtyStatsValue(rawVal, true)) return INVALID_STATS_INPUT;
  if (isSetValue(rawVal)) {
    const arr = Array.from(rawVal);
    if (arr.some((x) => hasDeepDirtyStatsValue(x, true))) {
      return INVALID_STATS_INPUT;
    }
    return normalizeWindowClauseList(arr);
  }
  if (Array.isArray(rawVal)) {
    if (rawVal.some((x) => hasDeepDirtyStatsValue(x, true))) {
      return INVALID_STATS_INPUT;
    }
  }
  return normalizeWindowClauseList(rawVal);
};

function isWindowWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
}

function isWindowNumericToken(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return DECIMAL_NUMBER_REGEX.test(s);
  }
  return false;
}

function mapWindowRowNumberPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  let orderCandidate: unknown;
  let partitionCandidate: unknown;

  for (let i = 1; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isRecord(arg)) {
      const keys = Object.keys(arg);
      if (
        i === tupleArr.length - 1 &&
        keys.some((k) => ROW_NUMBER_OPTIONS_KEY_SET.has(k))
      ) {
        const opts = copySafeOwnStatsProps(arg);
        const hasExplicitOrder = ROW_NUMBER_ORDER_CANDIDATE_KEYS.some(
          (k) => opts[k] !== undefined,
        );
        if (
          hasExplicitOrder &&
          orderCandidate !== undefined &&
          partitionCandidate === undefined
        ) {
          partitionCandidate = orderCandidate;
          orderCandidate = undefined;
        }
        Object.assign(out, opts);
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
      continue;
    }
    if (isWindowNumericToken(arg)) {
      if (out["limit"] === undefined) out["limit"] = arg;
      else if (out["offset"] === undefined) out["offset"] = arg;
    } else if (
      typeof arg === "string" &&
      WINDOW_DIRECTION_REGEX.test(arg.trim().replace(/^["'`]|["'`]$/g, "").trim()) &&
      out["direction"] === undefined
    ) {
      out["direction"] = arg;
    } else if (isWindowWhereString(arg) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else if (orderCandidate === undefined && out["orderBy"] === undefined) {
      orderCandidate = arg;
    } else if (partitionCandidate === undefined && out["partitionBy"] === undefined) {
      partitionCandidate = arg;
    } else if (out["selectColumns"] === undefined) {
      out["selectColumns"] = arg;
    }
  }

  if (orderCandidate !== undefined && out["orderBy"] === undefined) {
    out["orderBy"] = orderCandidate;
  }
  if (partitionCandidate !== undefined && out["partitionBy"] === undefined) {
    out["partitionBy"] = partitionCandidate;
  }
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `windowRowNumber`. */
export function unwrapWindowRowNumberCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapWindowRowNumberPositionalTuple);
}
