/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_hypothesis
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, `columns` 1/2/3-element
 * tuple/CSV shorthands, and rejects non-plain objects (`Date`, `RegExp`,
 * `ArrayBuffer`, `TypedArray`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  parseCorrelationColumnsList,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";

const HYPOTHESIS_COLUMN_CANDIDATE_KEYS = [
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
  "columns",
  "cols",
] as const;

const HYPOTHESIS_NON_SCALAR_KEYS = new Set<string>([
  "columns",
  "cols",
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const TEST_TYPE_MAP: Readonly<Record<string, string>> = {
  ttest_one: "ttest_one",
  one_sample_t: "ttest_one",
  one_sample: "ttest_one",
  one_sample_ttest: "ttest_one",
  one_sample_t_test: "ttest_one",
  "1_sample_ttest": "ttest_one",
  t_test_one: "ttest_one",
  ttest_1: "ttest_one",
  ttest1: "ttest_one",
  t_one: "ttest_one",
  ttest: "ttest_one",
  t_test: "ttest_one",
  ttest_two: "ttest_two",
  two_sample_t: "ttest_two",
  two_sample: "ttest_two",
  two_sample_ttest: "ttest_two",
  two_sample_t_test: "ttest_two",
  "2_sample_ttest": "ttest_two",
  t_test_two: "ttest_two",
  ttest_2: "ttest_two",
  ttest2: "ttest_two",
  t_two: "ttest_two",
  independent_ttest: "ttest_two",
  unpaired_ttest: "ttest_two",
  chi_square: "chi_square",
  chi_squared: "chi_square",
  chisquare: "chi_square",
  chisquared: "chi_square",
  chisq: "chi_square",
  chi2: "chi_square",
};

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

export const coerceHypothesisTestType = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const normalized = trimmed
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    return TEST_TYPE_MAP[normalized] ?? val;
  }
  return val;
};

export const coerceHypothesisExpectedMean = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return undefined;
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return coerceStatsNumber(val);
};

export const coerceHypothesisColumnsField = (rawCols: unknown): unknown => {
  if (rawCols === undefined || rawCols === null) return undefined;
  if (isNonPlainStatsObject(rawCols)) return INVALID_STATS_INPUT;
  const parsed = parseCorrelationColumnsList(rawCols);
  return parsed ?? rawCols;
};

export function splitHypothesisDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim()) &&
    ["main", "temp"].includes(
      unquoteIdentifier(direct.table.trim()).trim().toLowerCase(),
    )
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

function normalizeHypothesisTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitColumn = HYPOTHESIS_COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitColumn) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    preObj["table"] =
      ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
        ? `${t1}.${t0}`
        : `${t0}.${t1}`;
  }
}

export function preprocessHypothesisPreSplit(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsHypothesis");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, HYPOTHESIS_SNAKE_ALIAS_MAP);
  normalizeHypothesisTwoElementField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!HYPOTHESIS_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  if ("cols" in preObj) {
    const colsVal = preObj["cols"];
    if (colsVal === null || colsVal === undefined) {
      Reflect.deleteProperty(preObj, "cols");
    } else if (preObj["columns"] === undefined || preObj["columns"] === null) {
      preObj["columns"] = isNonPlainStatsObject(colsVal)
        ? INVALID_STATS_INPUT
        : colsVal;
      Reflect.deleteProperty(preObj, "cols");
    }
  }
  if (preObj["columns"] === null) {
    Reflect.deleteProperty(preObj, "columns");
  } else if (isNonPlainStatsObject(preObj["columns"])) {
    preObj["columns"] = INVALID_STATS_INPUT;
  }

  const moved = resolveAliasesMoved(preObj, HYPOTHESIS_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, HYPOTHESIS_ALIAS_MAP);
  for (const optCol of ["column2", "groupColumn"]) {
    const val = obj[optCol];
    if (typeof val === "string" && unquoteIdentifier(val.trim()).trim() === "") {
      Reflect.deleteProperty(obj, optCol);
    }
  }
  return obj;
}

function normalizeHypothesisTwoElementField(
  preObj: Record<string, unknown>,
): void {
  normalizeHypothesisTwoElementTableField(preObj);
}

export function preprocessHypothesisInput(raw: unknown): unknown {
  const pre = preprocessHypothesisPreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  const coercedType = coerceHypothesisTestType(obj["testType"]);

  if (obj["columns"] !== undefined) {
    const parsedCols = parseCorrelationColumnsList(obj["columns"]);
    const hasTbl = !isUnsetIdent(obj["table"]);
    const isSchemaOnlyTbl =
      typeof obj["table"] === "string" &&
      /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
    const hasCol1 = !isUnsetIdent(obj["column"]);
    const hasCol2 = !isUnsetIdent(obj["column2"]);
    const hasGrp = !isUnsetIdent(obj["groupColumn"]);

    if (parsedCols === null || parsedCols.length === 0 || parsedCols.length > 3) {
      obj["columns"] = INVALID_STATS_INPUT;
    } else if ((!hasTbl || isSchemaOnlyTbl) && parsedCols.length === 3) {
      if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = parsedCols[0];
      if (!hasCol1) obj["column"] = parsedCols[1];
      if (coercedType === "chi_square") {
        if (!hasGrp) obj["groupColumn"] = parsedCols[2];
      } else if (!hasCol2) {
        obj["column2"] = parsedCols[2];
      }
      Reflect.deleteProperty(obj, "columns");
    } else if (
      (!hasTbl || isSchemaOnlyTbl) &&
      parsedCols.length === 2 &&
      coercedType === "ttest_one" &&
      parsedCols[0] !== undefined &&
      !parsedCols[0].includes(".")
    ) {
      if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = parsedCols[0];
      if (!hasCol1) obj["column"] = parsedCols[1];
      Reflect.deleteProperty(obj, "columns");
    } else if (parsedCols.length === 2) {
      if (!hasCol1) obj["column"] = parsedCols[0];
      if (coercedType === "chi_square") {
        if (!hasGrp) obj["groupColumn"] = parsedCols[1];
        Reflect.deleteProperty(obj, "columns");
      } else if (coercedType === "ttest_two") {
        if (!hasCol2) obj["column2"] = parsedCols[1];
        Reflect.deleteProperty(obj, "columns");
      } else {
        obj["columns"] = INVALID_STATS_INPUT;
      }
    } else if (parsedCols.length === 1) {
      if (!hasCol1) obj["column"] = parsedCols[0];
      Reflect.deleteProperty(obj, "columns");
    }
  }

  if (coercedType === "chi_square") {
    if (isUnsetIdent(obj["groupColumn"]) && !isUnsetIdent(obj["column2"])) {
      obj["groupColumn"] = obj["column2"];
      Reflect.deleteProperty(obj, "column2");
    }
  }

  const isMissingTbl = isUnsetIdent(obj["table"]);
  const isSchemaOnlyTbl =
    typeof obj["table"] === "string" &&
    /^(?:main|temp)$/i.test(unquoteIdentifier(obj["table"].trim()).trim());
  if ((isMissingTbl || isSchemaOnlyTbl) && typeof obj["column"] === "string") {
    const splitCol = splitHypothesisDottedRef(obj["column"]);
    if (
      splitCol !== null &&
      (!isSchemaOnlyTbl ||
        !/^(?:main|temp)$/i.test(
          unquoteIdentifier(splitCol.table.trim()).trim(),
        ))
    ) {
      if (isSchemaOnlyTbl && isUnsetIdent(obj["schema"])) {
        obj["schema"] = obj["table"];
      }
      obj["table"] = splitCol.table;
      obj["column"] = splitCol.column;
    }
  } else if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const splitTbl = splitHypothesisDottedRef(obj["table"]);
    if (splitTbl !== null) {
      obj["table"] = splitTbl.table;
      obj["column"] = splitTbl.column;
    }
  }

  return obj;
}
