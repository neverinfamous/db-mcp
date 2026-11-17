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
  resolveDirectAliases,
  splitDottedRef,
  statsDirectNullToUndefined,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";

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
  typeof v === "string" && v.trim() === "";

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

export const DirectHypothesisTestTypeOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["ttest_one", "ttest_two", "chi_square"]).optional(),
);

export const DirectHypothesisNumberOptionalSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.number().optional(),
);

export const DirectHypothesisColumnsTupleSchema = z.preprocess(
  statsDirectNullToUndefined,
  z.array(z.string().trim().min(1)).length(2).optional(),
);

/**
 * Extract omitted-table dotted column hints for Direct MCP `sqlite_stats_hypothesis`.
 */
export function extractDirectHypothesisDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
  dottedCol2: string | undefined;
  dottedGroupCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
      dottedCol2: undefined,
      dottedGroupCol: undefined,
    };
  }
  const hasTable = DIRECT_HYPOTHESIS_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  let col = pickString(DIRECT_HYPOTHESIS_COL_KEYS);
  let col2 = pickString(DIRECT_HYPOTHESIS_COL2_KEYS);
  let groupCol = pickString(DIRECT_HYPOTHESIS_GROUP_KEYS);
  const rawCols = raw["columns"] ?? raw["cols"];
  if (Array.isArray(rawCols) && rawCols.length === 2) {
    if (col === undefined && typeof rawCols[0] === "string" && rawCols[0].trim() !== "") {
      col = rawCols[0];
    }
    if (col2 === undefined && typeof rawCols[1] === "string" && rawCols[1].trim() !== "") {
      col2 = rawCols[1];
    }
    if (groupCol === undefined && typeof rawCols[1] === "string" && rawCols[1].trim() !== "") {
      groupCol = rawCols[1];
    }
  }
  return {
    hasTable,
    schemaHint: pickString(DIRECT_HYPOTHESIS_SCHEMA_KEYS),
    dottedCol: col?.includes(".") === true ? col : undefined,
    dottedCol2: col2?.includes(".") === true ? col2 : undefined,
    dottedGroupCol: groupCol?.includes(".") === true ? groupCol : undefined,
  };
}

/**
 * Strict Direct MCP preprocessor for `sqlite_stats_hypothesis`.
 */
export function preprocessHypothesisDirectParams(raw: unknown): unknown {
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
  resolveDirectAliases(obj, HYPOTHESIS_DIRECT_ALIAS_MAP);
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
      if (obj["column"] === undefined || isBlankDirectString(obj["column"])) {
        obj["column"] = rawCols[0];
      }
      if (obj["column2"] === undefined || isBlankDirectString(obj["column2"])) {
        obj["column2"] = rawCols[1];
      }
      Reflect.deleteProperty(obj, "columns");
    } else if (testType === "chi_square") {
      if (obj["column"] === undefined || isBlankDirectString(obj["column"])) {
        obj["column"] = rawCols[0];
      }
      if (
        obj["groupColumn"] === undefined ||
        isBlankDirectString(obj["groupColumn"])
      ) {
        obj["groupColumn"] = rawCols[1];
      }
      Reflect.deleteProperty(obj, "columns");
    }
  }

  if (
    testType === "chi_square" &&
    (obj["groupColumn"] === undefined || isBlankDirectString(obj["groupColumn"])) &&
    typeof obj["column2"] === "string" &&
    !isBlankDirectString(obj["column2"])
  ) {
    obj["groupColumn"] = obj["column2"];
    Reflect.deleteProperty(obj, "column2");
  }

  if (typeof obj["expectedMean"] === "number" && Object.is(obj["expectedMean"], -0)) {
    obj["expectedMean"] = 0;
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
