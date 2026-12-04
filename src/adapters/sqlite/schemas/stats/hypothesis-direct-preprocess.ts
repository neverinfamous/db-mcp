/**
 * Direct MCP preprocessing helpers for `sqlite_stats_hypothesis`.
 * Isolated from `src/codemode/` to prevent ESM circular dependencies.
 */

import { z } from "zod";
import { unquoteIdentifier } from "../../../../utils/index.js";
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
import {
  shieldArraySymbols,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";

export const DIRECT_HYPOTHESIS_TABLE_KEYS = [
  "table",
  "tableName",
  "tbl",
  "name",
] as const;

export const DIRECT_HYPOTHESIS_SCHEMA_KEYS = [
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const DIRECT_HYPOTHESIS_COL_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "column1",
  "col1",
  "field1",
  "columnName1",
] as const;

export const DIRECT_HYPOTHESIS_COL2_KEYS = [
  "column2",
  "col2",
  "field2",
  "columnName2",
] as const;

export const DIRECT_HYPOTHESIS_GROUP_KEYS = [
  "groupColumn",
  "group",
  "groupBy",
  "groupByColumn",
  "groupField",
] as const;

export const HYPOTHESIS_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  test: "testType",
  type: "testType",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  column1: "column",
  col1: "column",
  field1: "column",
  columnName1: "column",
  col2: "column2",
  field2: "column2",
  columnName2: "column2",
  group: "groupColumn",
  groupBy: "groupColumn",
  groupByColumn: "groupColumn",
  groupField: "groupColumn",
  cols: "columns",
  mean: "expectedMean",
  mu: "expectedMean",
  hypothesizedMean: "expectedMean",
  populationMean: "expectedMean",
  targetMean: "expectedMean",
};

const HYPOTHESIS_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "testType",
  "test",
  "type",
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "column1",
  "col1",
  "field1",
  "columnName1",
  "column2",
  "col2",
  "field2",
  "columnName2",
  "groupColumn",
  "group",
  "groupBy",
  "groupByColumn",
  "groupField",
  "columns",
  "cols",
  "expectedMean",
  "mean",
  "mu",
  "hypothesizedMean",
  "populationMean",
  "targetMean",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
] as const;

const isBlankDirectString = (v: unknown): boolean =>
  typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "";

function stripBlankHypothesisAliases(obj: Record<string, unknown>): void {
  stripBlankGroup(obj, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(obj, "schema", ["database", "db", "alias"]);
  stripBlankGroup(obj, "testType", ["test", "type"]);
  stripBlankGroup(obj, "column", [
    "columnName",
    "col",
    "field",
    "valueColumn",
    "targetColumn",
    "column1",
    "col1",
    "field1",
    "columnName1",
  ]);
  stripBlankGroup(obj, "column2", ["col2", "field2", "columnName2"]);
  stripBlankGroup(obj, "groupColumn", [
    "group",
    "groupBy",
    "groupByColumn",
    "groupField",
  ]);
}

function splitDirectHypothesisDotted(
  val: string,
): { table: string; column: string } | null {
  return splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
}

function stripMatchingTablePrefix(
  val: unknown,
  tableRef: unknown,
): unknown {
  if (typeof val !== "string" || typeof tableRef !== "string") return val;
  const split = splitDirectHypothesisDotted(val);
  if (split === null) return val;
  const normDerived = unquoteIdentifier(tableRef.trim()).trim().toLowerCase();
  const normPrefix = unquoteIdentifier(split.table.trim()).trim().toLowerCase();
  return normPrefix === normDerived ? split.column : val;
}

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

export const DirectHypothesisTestTypeOptionalSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z.enum(["ttest_one", "ttest_two", "chi_square"]).optional(),
);

export const DirectHypothesisNumberOptionalSchema = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().optional(),
);

export const DirectHypothesisColumnsTupleSchema = z.preprocess(
  shieldDirectArraySymbols,
  z.array(z.string().trim().min(1)).length(2).optional(),
);

/**
 * Normalize clean Direct MCP `sqlite_stats_hypothesis` inputs (dirty-input
 * guards, null deletion, blank-alias stripping, alias mapping without blank
 * canonical overrides, 2-column tuple unpacking, and WHERE polymorphism)
 * without prematurely splitting dotted column strings at the last dot.
 */
export function preprocessHypothesisDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of HYPOTHESIS_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankHypothesisAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, HYPOTHESIS_DIRECT_ALIAS_MAP);
  stripBlankHypothesisAliases(obj);
  normalizeWherePolymorphism(obj);

  // Expand 2-column tuple shorthand only for ttest_two / chi_square with valid string pairs;
  // leave invalid `columns` untouched so `.superRefine()` reports readable field errors.
  const rawCols = obj["columns"];
  const testType = obj["testType"];
  if (
    Array.isArray(rawCols) &&
    rawCols.length === 2 &&
    rawCols.every((c) => typeof c === "string" && !isBlankDirectString(c))
  ) {
    if (testType === "ttest_two") {
      if (obj["column"] === undefined) {
        obj["column"] = rawCols[0];
      }
      if (obj["column2"] === undefined) {
        obj["column2"] = rawCols[1];
      }
      Reflect.deleteProperty(obj, "columns");
    } else if (testType === "chi_square") {
      if (obj["column"] === undefined) {
        obj["column"] = rawCols[0];
      }
      if (obj["groupColumn"] === undefined) {
        obj["groupColumn"] = rawCols[1];
      }
      Reflect.deleteProperty(obj, "columns");
    }
  }

  if (
    testType === "chi_square" &&
    obj["groupColumn"] === undefined &&
    typeof obj["column2"] === "string" &&
    !isBlankDirectString(obj["column2"])
  ) {
    obj["groupColumn"] = obj["column2"];
    Reflect.deleteProperty(obj, "column2");
  }

  if (typeof obj["expectedMean"] === "number" && Object.is(obj["expectedMean"], -0)) {
    obj["expectedMean"] = 0;
  }

  return obj;
}

/**
 * Strict Direct MCP preprocessor for `sqlite_stats_hypothesis`.
 */
export function preprocessHypothesisDirectParams(raw: unknown): unknown {
  const obj = preprocessHypothesisDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  // Derive table from qualified `table.column` ONLY when `table` was genuinely omitted.
  if (obj["table"] === undefined) {
    for (const key of ["column", "column2", "groupColumn"] as const) {
      if (typeof obj[key] === "string" && obj["table"] === undefined) {
        const split = splitDirectHypothesisDotted(obj[key]);
        if (split !== null) {
          obj["table"] = split.table;
          obj[key] = split.column;
        }
      }
    }
    if (obj["table"] !== undefined) {
      obj["column"] = stripMatchingTablePrefix(obj["column"], obj["table"]);
      obj["column2"] = stripMatchingTablePrefix(obj["column2"], obj["table"]);
      obj["groupColumn"] = stripMatchingTablePrefix(obj["groupColumn"], obj["table"]);
    }
  }

  return obj;
}
