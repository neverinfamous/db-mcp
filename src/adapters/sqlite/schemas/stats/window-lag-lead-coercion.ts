/**
 * Alias Maps & Field Coercion Helpers for sqlite_window_lag_lead and sqlite_stats_windowLagLead
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import { WINDOW_SELECT_COL_KEYS } from "./window-common-fields.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_INT64_BIG = -9223372036854775808n;
const MAX_INT64_BIG = 9223372036854775807n;

export const WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> =
  {
    table_name: "tableName",
    column_name: "columnName",
    value_column: "valueColumn",
    target_column: "targetColumn",
    order_by: "orderBy",
    sort_by: "sortBy",
    order_column: "orderColumn",
    sort_column: "sortColumn",
    order_direction: "orderDirection",
    sort_order: "sortOrder",
    lag_offset: "lagOffset",
    lead_offset: "leadOffset",
    default_value: "defaultValue",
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

export const WINDOW_LAG_LEAD_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  operation: "direction",
  type: "direction",
  method: "direction",
  function: "direction",
  func: "direction",
  mode: "direction",
  dir: "direction",
  lagOffset: "offset",
  leadOffset: "offset",
  step: "offset",
  shift: "offset",
  default: "defaultValue",
  fallback: "defaultValue",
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
  skip: "pageOffset",
};

export const isLagLeadOrderModifier = (v: unknown): v is string =>
  typeof v === "string" &&
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
    v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim(),
  );

export const coerceLagLeadOperation = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    return trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
  }
  return val;
};

export const coerceLagLeadDirectionField = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (isLagLeadOrderModifier(trimmed)) return trimmed;
    return coerceLagLeadOperation(trimmed);
  }
  return val;
};

export const coerceLagLeadDefaultValue = (rawVal: unknown): unknown => {
  if (rawVal === undefined) return undefined;
  if (rawVal === null) return null;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "number") {
    return Number.isFinite(val)
      ? Object.is(val, -0)
        ? 0
        : val
      : INVALID_STATS_INPUT;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) return Number(val);
    if (val >= MIN_INT64_BIG && val <= MAX_INT64_BIG) return String(val);
    return INVALID_STATS_INPUT;
  }
  if (typeof val === "object") return INVALID_STATS_INPUT;
  return val;
};

export function wasLagLeadSelectColumnsSingleString(raw: unknown): boolean {
  const unwrapped = unwrapStatsContainer(raw, "windowLagLead");
  if (!isRecord(unwrapped)) return false;
  for (const key of [
    ...WINDOW_SELECT_COL_KEYS,
    "select_columns",
    "include_columns",
    "return_columns",
    "column_names",
    "select_column",
  ]) {
    const val = unwrapped[key];
    if (
      typeof val === "string" &&
      !val.includes(",") &&
      !val.trim().startsWith("[")
    ) {
      return true;
    }
  }
  return false;
}
