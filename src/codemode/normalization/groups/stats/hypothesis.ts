/**
 * db-mcp - Stats Hypothesis Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetLikeValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  isMainOrTempSchema,
  isNumericStatsScalar,
  isTwoColArrayOrSet,
  pushStatsFallback,
  splitUnquotedDotted,
} from "./helpers.js";

const isWhereStringHyp = (v: unknown): boolean =>
  typeof v === "string" &&
  !/[;]|--|\/\*/.test(v) &&
  /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v);

const TTEST_ONE_NAMES = new Set([
  "ttest_one", "one_sample_ttest", "one_sample_t", "one_sample", "ttest_1",
  "ttest1", "t_one", "1_sample_ttest", "t_test_one", "one_sample_t_test", "ttest", "t_test",
]);
const TTEST_TWO_NAMES = new Set([
  "ttest_two", "two_sample_ttest", "two_sample_t", "two_sample", "ttest_2",
  "ttest2", "t_two", "2_sample_ttest", "t_test_two", "two_sample_t_test",
  "independent_ttest", "unpaired_ttest",
]);
const CHI_SQUARE_NAMES = new Set([
  "chi_square", "chi_squared", "chisquare", "chisquared", "chisq", "chi2",
]);

function classifyHypothesisTest(
  v: unknown,
): "ttest_one" | "ttest_two" | "chi_square" | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (TTEST_ONE_NAMES.has(s)) return "ttest_one";
  if (TTEST_TWO_NAMES.has(s)) return "ttest_two";
  if (CHI_SQUARE_NAMES.has(s)) return "chi_square";
  return undefined;
}

function isTwoColStringHyp(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return (
        Array.isArray(parsed) &&
        parsed.length === 2 &&
        typeof parsed[0] === "string" &&
        typeof parsed[1] === "string"
      );
    } catch {
      return false;
    }
  }
  if (trimmed.includes(",") && !trimmed.startsWith('"') && !trimmed.startsWith("'") && !trimmed.startsWith("`")) {
    return trimmed.split(",").map((s) => s.trim()).filter((s) => s !== "").length === 2;
  }
  return false;
}

function extractTableFromTwoCols(v: unknown): string | null {
  let firstCol: string | undefined;
  const arr = isSetLikeValue(v) ? Array.from(v) : v;
  if (Array.isArray(arr) && typeof arr[0] === "string") {
    firstCol = arr[0];
  } else if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) && typeof parsed[0] === "string") firstCol = parsed[0];
      } catch {
        // ignore
      }
    } else if (trimmed.includes(",")) {
      firstCol = trimmed.split(",")[0]?.trim();
    }
  }
  if (firstCol === undefined) return null;
  const split = splitUnquotedDotted(firstCol, true);
  return split !== null ? split.table : null;
}

const hasHypothesisOptKey = (v: unknown): boolean =>
  isRecord(v) && (
    "testType" in v || "test" in v || "type" in v ||
    "column" in v || "col" in v || "columns" in v || "cols" in v ||
    "column1" in v || "col1" in v
  );

const isPlainHypothesisString = (a: unknown): boolean =>
  typeof a === "string" &&
  classifyHypothesisTest(a) === undefined &&
  !isNumericStatsScalar(a) &&
  !isWhereStringHyp(a) &&
  !isTwoColStringHyp(a);

function detectHypothesisTest(
  args: unknown[],
): "ttest_one" | "ttest_two" | "chi_square" | undefined {
  for (const a of args.slice(1)) {
    const direct = classifyHypothesisTest(a);
    if (direct !== undefined) return direct;
    if (isRecord(a)) {
      const nested = classifyHypothesisTest(
        Reflect.get(a, "testType") ?? Reflect.get(a, "test") ?? Reflect.get(a, "type"),
      );
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function combineHypothesisSchemaTable(
  args: unknown[],
  detectedTest: "ttest_one" | "ttest_two" | "chi_square" | undefined,
): unknown[] {
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isSecondArgTestType = classifyHypothesisTest(args[1]) !== undefined;
  const hasTestOrColAfter =
    classifyHypothesisTest(args[2]) !== undefined ||
    isTwoColArrayOrSet(args[2]) ||
    isTwoColStringHyp(args[2]) ||
    (args.length >= 4 && typeof args[2] === "string") ||
    hasHypothesisOptKey(args[2]);
  const isMainOrTemp = isMainOrTempSchema(cleanArg0);
  const isArg1MainOrTemp = !isMainOrTemp && isMainOrTempSchema(cleanArg1);
  const isSwappedMainOrTemp = isArg1MainOrTemp && !cleanArg0.includes(".");
  const hasTwoColTuple = args.some((a) => isTwoColArrayOrSet(a) || isTwoColStringHyp(a));
  const colsAfterArg1 = args.slice(2).filter(isPlainHypothesisString).length;
  const twoColTest = detectedTest === "ttest_two" || detectedTest === "chi_square";
  const neededColsAfterArg1 = hasTwoColTuple ? 0 : twoColTest ? 2 : 1;
  const expectedTableAndColCount = hasTwoColTuple ? 1 : twoColTest ? 3 : 2;
  const isExtraLeadingSchema =
    args.filter(isPlainHypothesisString).length > expectedTableAndColCount &&
    cleanArg0 !== "" && !cleanArg0.includes(".") &&
    !isWhereStringHyp(args[0]) && !isNumericStatsScalar(args[0]) &&
    classifyHypothesisTest(args[0]) === undefined &&
    !isWhereStringHyp(args[1]) && !isNumericStatsScalar(args[1]);

  if (
    (isMainOrTemp || (isExtraLeadingSchema && !isSwappedMainOrTemp)) &&
    cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1) && !isSecondArgTestType && hasTestOrColAfter
  ) {
    const splitArg1 = colsAfterArg1 < neededColsAfterArg1 ? splitUnquotedDotted(rawTbl, true) : null;
    return splitArg1 !== null
      ? [`${cleanArg0}.${splitArg1.table}`, splitArg1.column, ...args.slice(2)]
      : [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isArg1MainOrTemp && cleanArg0 !== "" && !isSecondArgTestType && hasTestOrColAfter) {
    const splitArg0 = colsAfterArg1 < neededColsAfterArg1 ? splitUnquotedDotted(rawArg0, true) : null;
    if (splitArg0 !== null) {
      return [`${cleanArg1}.${splitArg0.table}`, splitArg0.column, ...args.slice(2)];
    }
    if (isSwappedMainOrTemp) {
      return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
    }
  }
  return args;
}

function preprocessHypothesisArgs(initialArgs: unknown[]): {
  args: unknown[];
  detectedTest: "ttest_one" | "ttest_two" | "chi_square" | undefined;
} {
  let args = initialArgs;
  if (isTwoColArrayOrSet(args[0]) || isTwoColStringHyp(args[0])) {
    const tblFromCols = extractTableFromTwoCols(args[0]);
    if (tblFromCols !== null) {
      const cleanArg1 = cleanStatsIdent(args[1]);
      args = isMainOrTempSchema(cleanArg1)
        ? [`${cleanArg1}.${tblFromCols}`, args[0], ...args.slice(2)]
        : [tblFromCols, ...args];
    }
  } else if (
    typeof args[0] === "string" &&
    isMainOrTempSchema(args[0]) &&
    (isTwoColArrayOrSet(args[1]) || isTwoColStringHyp(args[1]))
  ) {
    const tblFromCols = extractTableFromTwoCols(args[1]);
    if (tblFromCols !== null) {
      args = [`${cleanStatsIdent(args[0])}.${tblFromCols}`, ...args.slice(1)];
    }
  }
  const detectedTest = detectHypothesisTest(args);
  args = combineHypothesisSchemaTable(args, detectedTest);
  return { args, detectedTest };
}

function assignHypothesisStringArg(
  dynamicMapping: string[],
  detectedTest: string | undefined,
  secondColKey: string,
): void {
  if (!dynamicMapping.includes("testType") && detectedTest === undefined) {
    dynamicMapping.push("testType");
  } else if (!dynamicMapping.includes("column") && !dynamicMapping.includes("columns")) {
    dynamicMapping.push("column");
  } else if (!dynamicMapping.includes(secondColKey)) {
    dynamicMapping.push(secondColKey);
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  }
}

function assignHypothesisTailArg(
  dynamicMapping: string[],
  arg: unknown,
  detectedTest: string | undefined,
  secondColKey: string,
  restKeys: readonly string[],
): void {
  if (!dynamicMapping.includes("testType") && classifyHypothesisTest(arg) !== undefined) {
    dynamicMapping.push("testType");
  } else if (
    (isTwoColArrayOrSet(arg) || isTwoColStringHyp(arg)) &&
    !dynamicMapping.includes("columns") &&
    !dynamicMapping.includes("column")
  ) {
    dynamicMapping.push("columns");
  } else if (isNumericStatsScalar(arg) && !dynamicMapping.includes("expectedMean")) {
    dynamicMapping.push("expectedMean");
  } else if (
    (Array.isArray(arg) || (isRecord(arg) && !isBinaryOrDateValue(arg)) || isWhereStringHyp(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if (typeof arg === "string") {
    assignHypothesisStringArg(dynamicMapping, detectedTest, secondColKey);
  } else {
    pushStatsFallback(dynamicMapping, restKeys);
  }
}

export function normalizeStatsHypothesis(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsHypothesis" || scopedKey === "stats.statsHypothesis" ||
    methodName === "hypothesis" || scopedKey === "stats.hypothesis" ||
    methodName === "ttest" || scopedKey === "stats.ttest"
  ) {
    const pre = preprocessHypothesisArgs(args);
    args = pre.args;
    const dynamicMapping: string[] = ["table"];
    const secondColKey = pre.detectedTest === "chi_square" ? "groupColumn" : "column2";
    const restKeys = ["testType", "column", "expectedMean", secondColKey, "conditions"];
    for (let i = 1; i < args.length; i++) {
      assignHypothesisTailArg(dynamicMapping, args[i], pre.detectedTest, secondColKey, restKeys);
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
