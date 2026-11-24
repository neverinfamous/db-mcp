/**
 * db-mcp - Stats Correlation Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  isMainOrTempSchema,
  isTwoColArrayOrSet,
  isTwoColCommaString,
  splitUnquotedDotted,
} from "./helpers.js";

const isWhereStringCorr = (v: unknown): boolean =>
  typeof v === "string" &&
  !/^["'`[].*["'`\]]$/.test(v.trim()) &&
  /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(v);

function preprocessCorrelationArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    !isTwoColCommaString(args[0]) &&
    typeof args[1] === "string" &&
    !isTwoColCommaString(args[1]) &&
    !isWhereStringCorr(args[1])
  ) {
    const split0 = splitUnquotedDotted(args[0], true);
    if (
      split0 !== null &&
      !isMainOrTempSchema(split0.table) &&
      (args.length === 2 || isWhereStringCorr(args[2]) || isRecord(args[2]) || Array.isArray(args[2]))
    ) {
      args = [split0.table, split0.column, ...args.slice(1)];
    }
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    !isTwoColCommaString(args[0]) &&
    typeof args[1] === "string" &&
    !isTwoColCommaString(args[1]) &&
    !isWhereStringCorr(args[1])
  ) {
    const rawArg0 = args[0].trim();
    const cleanArg0 = cleanStatsIdent(rawArg0);
    const rawTbl = args[1].trim();
    const cleanArg1 = cleanStatsIdent(rawTbl);
    const isTupleAt2 = isTwoColArrayOrSet(args[2]) || isTwoColCommaString(args[2]);
    const isTwoColsAt2And3 =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isWhereStringCorr(args[2]) &&
      typeof args[3] === "string" &&
      !isWhereStringCorr(args[3]) &&
      !args[3].trim().startsWith("{") &&
      !args[3].trim().startsWith("[");
    if (cleanArg0 !== "" && !isWhereStringCorr(args[0]) && (isTupleAt2 || isTwoColsAt2And3)) {
      if (cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1)) {
        args = [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
      } else if (isMainOrTempSchema(cleanArg1)) {
        args = [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
      }
    }
  }
  return args;
}

export function normalizeStatsCorrelation(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsCorrelation" || scopedKey === "stats.statsCorrelation" ||
    methodName === "correlation" || scopedKey === "stats.correlation" ||
    methodName === "correlate" || scopedKey === "stats.correlate" ||
    methodName === "corr" || scopedKey === "stats.corr"
  ) {
    args = preprocessCorrelationArgs(args);
    const isColsAt0 = args.length >= 1 && (isTwoColArrayOrSet(args[0]) || isTwoColCommaString(args[0]));
    if (isColsAt0) {
      effectiveParamMapping =
        args.length >= 2 && typeof args[1] === "string" && !isWhereStringCorr(args[1])
          ? ["columns", "table", "conditions"]
          : ["columns", "conditions"];
    } else if (
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColCommaString(args[1]) &&
          (args.length === 2 || isRecord(args[2]) || Array.isArray(args[2]) || isWhereStringCorr(args[2]))))
    ) {
      effectiveParamMapping = ["table", "columns", "conditions"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
