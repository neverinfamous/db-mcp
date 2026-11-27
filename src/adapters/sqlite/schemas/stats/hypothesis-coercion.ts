/**
 * Code Mode coercion and container-unwrapping helpers for `sqlite_stats_hypothesis`.
 * Isolated from `src/codemode/` to prevent ESM circular dependencies.
 */

import { DECIMAL_NUMBER_REGEX, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import { unwrapStatsContainerGeneric } from "./outliers-reg-coercion.js";
import {
  coerceStatsNumber,
  parseCorrelationColumnsList,
} from "./percentile-corr-coercion.js";

export const TEST_TYPE_MAP: ReadonlyMap<string, string> = new Map([
  ["ttest_one", "ttest_one"],
  ["one_sample_t", "ttest_one"],
  ["one_sample", "ttest_one"],
  ["one_sample_ttest", "ttest_one"],
  ["one_sample_t_test", "ttest_one"],
  ["1_sample_ttest", "ttest_one"],
  ["t_test_one", "ttest_one"],
  ["ttest_1", "ttest_one"],
  ["ttest1", "ttest_one"],
  ["t_one", "ttest_one"],
  ["ttest", "ttest_one"],
  ["t_test", "ttest_one"],
  ["ttest_two", "ttest_two"],
  ["two_sample_t", "ttest_two"],
  ["two_sample", "ttest_two"],
  ["two_sample_ttest", "ttest_two"],
  ["two_sample_t_test", "ttest_two"],
  ["2_sample_ttest", "ttest_two"],
  ["t_test_two", "ttest_two"],
  ["ttest_2", "ttest_two"],
  ["ttest2", "ttest_two"],
  ["t_two", "ttest_two"],
  ["independent_ttest", "ttest_two"],
  ["unpaired_ttest", "ttest_two"],
  ["chi_square", "chi_square"],
  ["chi_squared", "chi_square"],
  ["chisquare", "chi_square"],
  ["chisquared", "chi_square"],
  ["chisq", "chi_square"],
  ["chi2", "chi_square"],
]);

export const HYPOTHESIS_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  test_type: "testType",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  column_1: "column1",
  col_1: "col1",
  column_name_1: "columnName1",
  field_1: "field1",
  column_2: "column2",
  col_2: "col2",
  column_name_2: "columnName2",
  field_2: "field2",
  group_column: "groupColumn",
  group_by: "groupBy",
  group_by_column: "groupByColumn",
  group_field: "groupField",
  expected_mean: "expectedMean",
  hypothesized_mean: "hypothesizedMean",
  population_mean: "populationMean",
  target_mean: "targetMean",
  where_clause: "whereClause",
};

export const HYPOTHESIS_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  mean: "expectedMean",
  mu: "expectedMean",
  hypothesizedMean: "expectedMean",
  populationMean: "expectedMean",
  targetMean: "expectedMean",
};

const HYPOTHESIS_OPTIONS_KEY_SET = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "schema",
  "database",
  "db",
  "alias",
  "testType",
  "test_type",
  "test",
  "type",
  "column",
  "column2",
  "groupColumn",
  "group_column",
  "columns",
  "cols",
  "expectedMean",
  "expected_mean",
  "mean",
  "mu",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
]);

export const coerceHypothesisTestType = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (hasDeepDirtyStatsValue(rawVal, true)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (hasDeepDirtyStatsValue(val, true)) return INVALID_STATS_INPUT;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const normalized = trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return TEST_TYPE_MAP.get(normalized) ?? val;
  }
  return val;
};

export const coerceHypothesisExpectedMean = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (hasDeepDirtyStatsValue(rawVal, true)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (hasDeepDirtyStatsValue(val, true)) return INVALID_STATS_INPUT;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return coerceStatsNumber(val);
};

export const coerceHypothesisColumnsField = (rawCols: unknown): unknown => {
  if (rawCols === undefined || rawCols === null) return undefined;
  if (hasDeepDirtyStatsValue(rawCols, true)) return INVALID_STATS_INPUT;
  const parsed = parseCorrelationColumnsList(rawCols);
  return parsed ?? rawCols;
};

function isHypWhereString(v: unknown): boolean {
  return (
    typeof v === "string" &&
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
}

function isHypNumericToken(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return DECIMAL_NUMBER_REGEX.test(s);
  }
  return false;
}

function mapHypothesisPositionalTuple(
  tupleArr: unknown[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  let col1: unknown;
  let col2OrGroup: unknown;

  for (let i = 1; i < tupleArr.length; i++) {
    const arg = tupleArr[i];
    if (isRecord(arg)) {
      const keys = Object.keys(arg);
      if (
        i === tupleArr.length - 1 &&
        keys.some((k) => HYPOTHESIS_OPTIONS_KEY_SET.has(k))
      ) {
        Object.assign(out, copySafeOwnStatsProps(arg));
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
      continue;
    }
    const coercedType = coerceHypothesisTestType(arg);
    if (
      (coercedType === "ttest_one" ||
        coercedType === "ttest_two" ||
        coercedType === "chi_square") &&
      out["testType"] === undefined
    ) {
      out["testType"] = coercedType;
    } else if (isHypNumericToken(arg) && out["expectedMean"] === undefined) {
      out["expectedMean"] = arg;
    } else if (Array.isArray(arg)) {
      if (
        col1 === undefined &&
        arg.length === 2 &&
        arg.every((c) => typeof c === "string") &&
        out["columns"] === undefined
      ) {
        out["columns"] = arg;
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
    } else if (isHypWhereString(arg) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else if (
      col1 === undefined &&
      out["column"] === undefined &&
      out["columns"] === undefined
    ) {
      col1 = arg;
    } else if (col2OrGroup === undefined) {
      col2OrGroup = arg;
    }
  }

  if (col1 !== undefined && out["column"] === undefined) out["column"] = col1;
  if (col2OrGroup !== undefined) {
    if (out["testType"] === "chi_square") {
      if (out["groupColumn"] === undefined) out["groupColumn"] = col2OrGroup;
    } else if (out["column2"] === undefined) {
      out["column2"] = col2OrGroup;
    }
  }
  return out;
}

/** Unwrap Code Mode Map/Set/Array containers for `sqlite_stats_hypothesis`. */
export function unwrapHypothesisCodeModeContainer(raw: unknown): unknown {
  return unwrapStatsContainerGeneric(raw, mapHypothesisPositionalTuple);
}
