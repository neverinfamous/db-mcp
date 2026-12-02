/**
 * Direct MCP preprocessing helpers for `sqlite_window_row_number` /
 * `sqlite_stats_windowRowNumber`. Isolated from `src/codemode/`.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  maskSqlQuotedSegments,
  splitTrailingOrderByModifier,
  stripTrailingOrderByModifier,
} from "../../../../utils/sql-comments.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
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
import {
  shieldArraySymbols,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import { appendOrderDirection } from "./helpers.js";

export const WINDOW_DIRECTION_REGEX =
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i;

export const DIRECT_ROW_NUMBER_TABLE_KEYS = [
  "table",
  "tableName",
  "tbl",
  "name",
] as const;

export const DIRECT_ROW_NUMBER_SCHEMA_KEYS = [
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const DIRECT_ROW_NUMBER_ORDER_KEYS = [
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

export const WINDOW_ROW_NUMBER_DIRECT_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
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

const ROW_NUMBER_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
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

function stripBlankRowNumberAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "orderBy", [
    "order",
    "sort",
    "sortBy",
    "orderColumn",
    "sortColumn",
    "column",
    "col",
    "columnName",
    "field",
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

export function deriveDirectRowNumberTableFromOrderBy(
  obj: Record<string, unknown>,
): void {
  if (obj["table"] !== undefined || typeof obj["orderBy"] !== "string") {
    return;
  }
  const rawOrder = obj["orderBy"].trim();
  if (rawOrder === "") return;

  const maskedOrder = maskSqlQuotedSegments(rawOrder, (m) => "x".repeat(m.length));
  const commaIdx = maskedOrder.indexOf(",");
  if (commaIdx === -1) {
    const orderSplit = splitTrailingOrderByModifier(rawOrder);
    const colOnly = orderSplit.base.trim();
    const splitCol =
      splitDottedRef(colOnly) ?? splitDottedRef(unquoteIdentifier(colOnly));
    if (splitCol !== null) {
      obj["table"] = splitCol.table;
      obj["orderBy"] = `${splitCol.column}${orderSplit.modifier}`;
    }
    return;
  }

  const firstClause = rawOrder.slice(0, commaIdx).trim();
  const firstColOnly = stripTrailingOrderByModifier(firstClause);
  const unquotedFirstClause = unquoteIdentifier(firstClause);
  const unquotedFirstColOnly = stripTrailingOrderByModifier(unquotedFirstClause);
  const splitFirst =
    splitDottedRef(firstColOnly) ?? splitDottedRef(unquotedFirstColOnly);
  if (splitFirst !== null) {
    obj["table"] = splitFirst.table;
    if (splitDottedRef(firstColOnly) === null) {
      const modSuffix = splitTrailingOrderByModifier(unquotedFirstClause).modifier;
      const rebuiltFirst = `${splitFirst.column}${modSuffix}`;
      obj["orderBy"] = `${rebuiltFirst},${rawOrder.slice(commaIdx + 1)}`;
    }
  }
}

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

export const DirectRowNumberOffsetInt = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().int().min(0).optional(),
);

export const DirectRowNumberSelectColsSchema = z.preprocess(
  shieldDirectArraySymbols,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

export const DirectWindowDirectionSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z
    .string()
    .regex(
      WINDOW_DIRECTION_REGEX,
      "Invalid direction modifier; expected ASC, DESC, NULLS FIRST, NULLS LAST, or combinations like 'DESC NULLS LAST'",
    )
    .optional(),
);

export const DirectWindowIdentifierSchema = z.preprocess(
  shieldSymbol,
  z
    .string()
    .trim()
    .min(1)
    .refine((v) => !isBlankIdentifierValue(v), "Identifier cannot be blank"),
);

export const DIRECT_SELECT_COL_ALIAS_KEYS = [
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
] as const;

/**
 * Reject blank or quoted-empty elements in non-canonical `selectColumns` aliases
 * when both `selectColumns` and an alias are supplied in Direct MCP.
 */
export function rejectBlankDirectSelectColAliases(
  data: unknown,
  ctx: z.RefinementCtx,
): void {
  if (!isRecord(data)) return;
  for (const aliasKey of DIRECT_SELECT_COL_ALIAS_KEYS) {
    const val = data[aliasKey];
    if (Array.isArray(val) && val.some((c) => isBlankIdentifierValue(c))) {
      ctx.addIssue({
        code: "custom",
        path: [aliasKey],
        message: "Column name cannot be blank",
      });
    }
  }
}

/**
 * Base Direct MCP preprocessor for `sqlite_window_row_number` /
 * `sqlite_stats_windowRowNumber` (dirty guards, null deletion, blank-alias
 * stripping, alias resolution without blank canonical overrides, WHERE
 * polymorphism, and `direction` validation/merging) without prematurely
 * splitting dotted `orderBy` strings at the last dot.
 */
export function preprocessWindowRowNumberDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of ROW_NUMBER_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankRowNumberAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, WINDOW_ROW_NUMBER_DIRECT_ALIAS_MAP);
  stripBlankRowNumberAliases(obj);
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
          obj["orderBy"].trim() !== "" &&
          !isBlankIdentifierValue(obj["orderBy"])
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

  return obj;
}

/**
 * Strict Direct MCP preprocessor for `sqlite_window_row_number` /
 * `sqlite_stats_windowRowNumber`.
 */
export function preprocessWindowRowNumberDirectParams(raw: unknown): unknown {
  const obj = preprocessWindowRowNumberDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  deriveDirectRowNumberTableFromOrderBy(obj);
  return obj;
}
