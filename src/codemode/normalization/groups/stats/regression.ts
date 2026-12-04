/**
 * db-mcp - Stats Regression Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  isMainOrTempSchema,
  isNumericStatsScalar,
  isTwoColArrayOrSet,
  isTwoColCommaString,
  splitUnquotedDotted,
} from "./helpers.js";

const isWhereStringReg = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v)
  );
};

const isDegreeString = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:linear|quadratic|cubic|poly(?:nomial)?[_-\s]*[23])$/i.test(
    v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
  );

const REGRESSION_COL_OBJ_KEYS = new Set([
  "xColumn", "yColumn", "x", "y", "xColumnName", "yColumnName",
  "column1", "column2", "col1", "col2", "columnName1", "columnName2",
  "field1", "field2", "columnX", "columnY", "colX", "colY",
  "column1Name", "column2Name", "targetColumn1", "targetColumn2", "columns", "cols",
]);

function isRegressionColsRecord(v: unknown): boolean {
  if (!isRecord(v)) return false;
  if ("operator" in v || "op" in v || "value" in v || "val" in v || "values" in v) return false;
  return Array.from(REGRESSION_COL_OBJ_KEYS).some((k) => k in v);
}

function preprocessRegressionArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isTwoColCommaString(args[1]) &&
    !isWhereStringReg(args[1]) &&
    !isNumericStatsScalar(args[1]) &&
    !isDegreeString(args[1])
  ) {
    const split0 = splitUnquotedDotted(args[0], true);
    if (
      split0 !== null &&
      !isMainOrTempSchema(split0.table) &&
      (args.length === 2 || isNumericStatsScalar(args[2]) || isDegreeString(args[2]) ||
        isWhereStringReg(args[2]) || isRecord(args[2]) ||
        (Array.isArray(args[2]) && !isTwoColArrayOrSet(args[2]))) &&
      !(args.length >= 3 && isMainOrTempSchema(args[1]))
    ) {
      args = [split0.table, split0.column, ...args.slice(1)];
    }
  }
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string" ||
    isTwoColCommaString(args[1]) ||
    isWhereStringReg(args[1])
  ) {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isSwappedMainOrTemp =
    !isMainOrTempSchema(cleanArg0) && isMainOrTempSchema(cleanArg1) && !/^(?:main|temp)\./i.test(cleanArg0);
  const isTupleAt2 = isTwoColArrayOrSet(args[2]) || isTwoColCommaString(args[2]);
  const thirdIsColsRecord = isRegressionColsRecord(args[2]);
  const isTwoColsAt2And3 =
    args.length >= 4 &&
    typeof args[2] === "string" && !isWhereStringReg(args[2]) &&
    !isNumericStatsScalar(args[2]) && !isDegreeString(args[2]) &&
    typeof args[3] === "string" && !isWhereStringReg(args[3]) &&
    !isNumericStatsScalar(args[3]) && !isDegreeString(args[3]) &&
    !args[3].trim().startsWith("{") && !args[3].trim().startsWith("[");

  if (cleanArg0 !== "" && !isWhereStringReg(args[0]) && (isTupleAt2 || isTwoColsAt2And3 || thirdIsColsRecord)) {
    if (cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1)) {
      return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
    }
    if (isSwappedMainOrTemp) {
      return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
    }
  }
  return args;
}

export function normalizeStatsRegression(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsRegression" || scopedKey === "stats.statsRegression" ||
    methodName === "regression" || scopedKey === "stats.regression" ||
    methodName === "regress" || scopedKey === "stats.regress"
  ) {
    const isWhereString = isWhereStringReg;
    const isNumericArg = isNumericStatsScalar;
    const isTwoColString = isTwoColCommaString;
    args = preprocessRegressionArgs(args);
    const isColsAt0 =
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0]));
    const isColsTuple =
      !isColsAt0 &&
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColString(args[1]) &&
          (args.length === 2 || isNumericArg(args[2]) || isDegreeString(args[2]) ||
            isRecord(args[2]) || Array.isArray(args[2]) || isWhereString(args[2]))));
    const dynamicMapping: string[] = isColsAt0
      ? ["columns"]
      : isColsTuple
        ? ["table", "columns"]
        : ["table", "xColumn", "yColumn"];
    const startIdx = isColsAt0 ? 1 : isColsTuple ? 2 : 3;
    const restKeys = isColsAt0 ? ["table", "degree", "conditions"] : ["degree", "conditions"];
    const pushFallback = (mapping: string[]): void => {
      const fallback = restKeys.find((k) => !mapping.includes(k));
      if (fallback !== undefined) mapping.push(fallback);
    };
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if ((isNumericArg(arg) || isDegreeString(arg)) && !dynamicMapping.includes("degree")) {
        dynamicMapping.push("degree");
      } else if (
        isColsAt0 &&
        typeof arg === "string" &&
        !isWhereString(arg) && !isNumericArg(arg) && !isDegreeString(arg) &&
        !dynamicMapping.includes("table")
      ) {
        dynamicMapping.push("table");
      } else if (
        (Array.isArray(arg) || (isRecord(arg) && !isBinaryOrDateValue(arg)) || isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (!dynamicMapping.includes("degree")) {
        dynamicMapping.push("degree");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        pushFallback(dynamicMapping);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
