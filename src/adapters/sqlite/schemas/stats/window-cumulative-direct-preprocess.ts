/**
 * Direct MCP preprocessing helpers for `sqlite_window_running_total` /
 * `sqlite_stats_windowRunningTotal` and `sqlite_window_moving_avg` /
 * `sqlite_stats_windowMovingAvg`. Isolated from `src/codemode/`.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  splitDottedRef,
  statsDirectNullToUndefined,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  DIRECT_ROW_NUMBER_SCHEMA_KEYS,
  DIRECT_ROW_NUMBER_TABLE_KEYS,
  WINDOW_DIRECTION_REGEX,
  deriveDirectRowNumberTableFromOrderBy,
} from "./window-row-number-direct-preprocess.js";

export const DIRECT_CUMULATIVE_COL_KEYS = [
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

export const DIRECT_CUMULATIVE_ORDER_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
] as const;

export const DirectPositiveIntOptional = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(1).optional(),
);

export const DirectNonNegativeIntOptional = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(0).optional(),
);

export const WINDOW_RUNNING_TOTAL_DIRECT_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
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
  orderDirection: "direction",
  sortOrder: "direction",
  dir: "direction",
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

export const WINDOW_MOVING_AVG_DIRECT_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  ...WINDOW_RUNNING_TOTAL_DIRECT_ALIAS_MAP,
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

const CUMULATIVE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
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
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
  "partitionBy",
  "partition",
  "partitionColumn",
  "groupBy",
  "groupByColumn",
  "groupColumn",
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
  "limit",
  "n",
  "top",
  "max",
  "count",
  "maxResults",
  "maxRows",
  "offset",
  "pageOffset",
  "skip",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
] as const;

const MOVING_AVG_DIRECT_EXTRA_NULLABLE_FIELDS = [
  "windowSize",
  "window",
  "size",
  "period",
  "periods",
  "span",
  "k",
  "length",
  "preceding",
  "precedingRows",
  "before",
  "lookback",
  "following",
  "followingRows",
  "after",
  "lookahead",
] as const;

function stripBlankCumulativeAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "column", [
    "col",
    "columnName",
    "targetColumn",
    "valueColumn",
    "field",
    "sumColumn",
    "totalColumn",
    "avgColumn",
    "averageColumn",
  ]);
  stripBlankGroup(obj, "orderBy", [
    "order",
    "sort",
    "sortBy",
    "orderColumn",
    "sortColumn",
  ]);
  stripBlankGroup(obj, "partitionBy", [
    "partition",
    "partitionColumn",
    "groupBy",
    "groupByColumn",
    "groupColumn",
  ]);
  stripBlankGroup(obj, "direction", ["orderDirection", "sortOrder", "dir"]);
}

/**
 * Extract omitted-table dotted `column` / `orderBy` context for Direct MCP
 * cumulative window tools (`running_total`, `moving_avg`).
 */
export function extractDirectCumulativeDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
  dottedOrderBy: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
      dottedOrderBy: undefined,
    };
  }
  const hasTable = DIRECT_ROW_NUMBER_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (v === undefined || v === null) continue;
      return typeof v === "string" && v.trim() !== "" ? v : undefined;
    }
    return undefined;
  };
  const colStr = pickString(DIRECT_CUMULATIVE_COL_KEYS);
  const orderStr = pickString(DIRECT_CUMULATIVE_ORDER_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_ROW_NUMBER_SCHEMA_KEYS),
    dottedCol: colStr?.includes(".") === true ? colStr : undefined,
    dottedOrderBy: orderStr?.includes(".") === true ? orderStr : undefined,
  };
}

function preprocessCumulativeDirectParams(
  raw: unknown,
  aliasMap: Readonly<Record<string, string>>,
  extraNullableFields: readonly string[],
): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of [
    ...CUMULATIVE_DIRECT_NULLABLE_FIELDS,
    ...extraNullableFields,
  ]) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankCumulativeAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, aliasMap);
  stripBlankCumulativeAliases(obj);
  normalizeWherePolymorphism(obj);

  if (obj["direction"] !== undefined) {
    const dirVal = obj["direction"];
    if (typeof dirVal === "string") {
      const trimmed = dirVal.trim();
      if (trimmed === "") {
        Reflect.deleteProperty(obj, "direction");
      } else if (WINDOW_DIRECTION_REGEX.test(trimmed)) {
        if (
          typeof obj["orderBy"] === "string" &&
          obj["orderBy"].trim() !== ""
        ) {
          obj["orderBy"] = appendOrderDirection(obj["orderBy"], trimmed);
          Reflect.deleteProperty(obj, "direction");
        }
      } else {
        // Preserve invalid non-empty direction string for Zod `.regex(...)` reporting
        obj["direction"] = trimmed;
      }
    }
  }

  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const splitCol =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (splitCol !== null) {
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  }
  deriveDirectRowNumberTableFromOrderBy(obj);

  return obj;
}

/** Strict Direct MCP preprocessor for `sqlite_window_running_total` / `sqlite_stats_windowRunningTotal`. */
export function preprocessWindowRunningTotalDirectParams(raw: unknown): unknown {
  return preprocessCumulativeDirectParams(
    raw,
    WINDOW_RUNNING_TOTAL_DIRECT_ALIAS_MAP,
    [],
  );
}

/** Strict Direct MCP preprocessor for `sqlite_window_moving_avg` / `sqlite_stats_windowMovingAvg`. */
export function preprocessWindowMovingAvgDirectParams(raw: unknown): unknown {
  return preprocessCumulativeDirectParams(
    raw,
    WINDOW_MOVING_AVG_DIRECT_ALIAS_MAP,
    MOVING_AVG_DIRECT_EXTRA_NULLABLE_FIELDS,
  );
}
