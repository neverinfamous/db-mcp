/**
 * Direct MCP preprocessing helpers for `sqlite_window_lag_lead` /
 * `sqlite_stats_windowLagLead`. Isolated from `src/codemode/`.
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
  WINDOW_DIRECTION_REGEX,
  deriveDirectRowNumberTableFromOrderBy,
} from "./window-row-number-direct-preprocess.js";

export const DirectLagLeadOperationSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["lag", "lead"]).optional(),
);

export const DirectLagLeadDirectionSchema = z.preprocess(
  statsDirectNullToUndefined,
  z
    .string()
    .refine(
      (v) =>
        v === "lag" || v === "lead" || WINDOW_DIRECTION_REGEX.test(v.trim()),
      { message: 'Invalid direction: expected "lag" or "lead"' },
    )
    .optional(),
);

export const DirectLagLeadDefaultValueSchema = z
  .union([z.string(), z.number(), z.boolean(), z.null()])
  .optional();

export const WINDOW_LAG_LEAD_DIRECT_ALIAS_MAP: Readonly<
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
  sortOrder: "orderDirection",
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

const LAG_LEAD_DIRECT_NULLABLE_FIELDS = [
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
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
  "direction",
  "operation",
  "type",
  "method",
  "function",
  "func",
  "mode",
  "dir",
  "orderDirection",
  "sortOrder",
  "offset",
  "lagOffset",
  "leadOffset",
  "step",
  "shift",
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
  "pageOffset",
  "skip",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
] as const;

function stripBlankLagLeadAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "column", [
    "col",
    "columnName",
    "targetColumn",
    "valueColumn",
    "field",
  ]);
  stripBlankGroup(obj, "orderBy", [
    "order",
    "sort",
    "sortBy",
    "orderColumn",
    "sortColumn",
  ]);
  stripBlankGroup(obj, "direction", [
    "operation",
    "type",
    "method",
    "function",
    "func",
    "mode",
    "dir",
  ]);
  stripBlankGroup(obj, "orderDirection", ["sortOrder"]);
  stripBlankGroup(obj, "partitionBy", [
    "partition",
    "partitionColumn",
    "groupBy",
    "groupByColumn",
    "groupColumn",
  ]);
}

/**
 * Base Direct MCP preprocessor for `sqlite_window_lag_lead` /
 * `sqlite_stats_windowLagLead` (dirty guards, null deletion, blank-alias
 * stripping, alias resolution without blank canonical overrides, WHERE
 * polymorphism, and `direction`/`orderDirection` disambiguation) without
 * prematurely splitting dotted `column`/`orderBy` strings at the last dot.
 */
export function preprocessWindowLagLeadDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of LAG_LEAD_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  for (const defKey of ["defaultValue", "default", "fallback"] as const) {
    if (defKey in obj && obj[defKey] === undefined) {
      Reflect.deleteProperty(obj, defKey);
    } else if (
      typeof obj[defKey] === "number" &&
      Object.is(obj[defKey], -0)
    ) {
      obj[defKey] = 0;
    }
  }
  if (
    typeof obj["direction"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(obj["direction"].trim())
  ) {
    if (
      obj["orderDirection"] === undefined &&
      obj["sortOrder"] === undefined
    ) {
      obj["orderDirection"] = obj["direction"].trim();
    }
    Reflect.deleteProperty(obj, "direction");
  }
  if (
    typeof obj["dir"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(obj["dir"].trim())
  ) {
    if (
      obj["orderDirection"] === undefined &&
      obj["sortOrder"] === undefined
    ) {
      obj["orderDirection"] = obj["dir"].trim();
    }
    Reflect.deleteProperty(obj, "dir");
  }

  stripBlankLagLeadAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, WINDOW_LAG_LEAD_DIRECT_ALIAS_MAP);
  stripBlankLagLeadAliases(obj);
  normalizeWherePolymorphism(obj);

  if (obj["orderDirection"] !== undefined) {
    const od = obj["orderDirection"];
    if (typeof od === "string") {
      const trimmed = od.trim();
      if (trimmed === "") {
        Reflect.deleteProperty(obj, "orderDirection");
      } else if (WINDOW_DIRECTION_REGEX.test(trimmed)) {
        if (
          typeof obj["orderBy"] === "string" &&
          obj["orderBy"].trim() !== ""
        ) {
          obj["orderBy"] = appendOrderDirection(obj["orderBy"], trimmed);
          Reflect.deleteProperty(obj, "orderDirection");
        }
      } else {
        obj["orderDirection"] = trimmed;
      }
    }
  }

  return obj;
}

/**
 * Strict Direct MCP preprocessor for `sqlite_window_lag_lead` /
 * `sqlite_stats_windowLagLead`.
 */
export function preprocessWindowLagLeadDirectParams(raw: unknown): unknown {
  const obj = preprocessWindowLagLeadDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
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
