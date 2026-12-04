/**
 * db-mcp - Stats Outliers Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  hasSingleColumnOptionKey,
  isMainOrTempSchema,
  isNumericStatsScalar,
  pushStatsFallback,
  splitUnquotedDotted,
} from "./helpers.js";

const isWhereStringOutliers = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && /[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v);
};

const OUTLIER_METHODS = new Set([
  "iqr", "zscore", "z-score", "z_score", "interquartile", "interquartile_range",
]);

const isOutlierMethodString = (v: unknown): boolean =>
  typeof v === "string" &&
  OUTLIER_METHODS.has(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase().replace(/[\s-]+/g, "_"));

function isOutlierSecondOrThird(v: unknown): boolean {
  return (
    isOutlierMethodString(v) ||
    isNumericStatsScalar(v) ||
    isWhereStringOutliers(v) ||
    Array.isArray(v) ||
    isRecord(v)
  );
}

function preprocessOutliersArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  if (args.length >= 2 && typeof args[0] === "string") {
    const split0 = splitUnquotedDotted(args[0], true);
    if (
      split0 !== null &&
      !isMainOrTempSchema(split0.table) &&
      !hasSingleColumnOptionKey(args[1]) &&
      isOutlierSecondOrThird(args[1])
    ) {
      args = [split0.table, split0.column, ...args.slice(1)];
    } else if (
      split0 !== null &&
      args.length >= 3 &&
      typeof args[1] === "string" &&
      isMainOrTempSchema(args[1]) &&
      !hasSingleColumnOptionKey(args[2]) &&
      isOutlierSecondOrThird(args[2])
    ) {
      args = [
        combineSchemaTableIdent(cleanStatsIdent(args[1]), split0.table),
        split0.column,
        ...args.slice(2),
      ];
    }
  }
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isKnownSchema = isMainOrTempSchema(cleanArg0);
  const isSwappedMainOrTemp =
    !isKnownSchema && isMainOrTempSchema(cleanArg1) && !/^(?:main|temp)\./i.test(cleanArg0);
  const thirdIsColRecord = hasSingleColumnOptionKey(args[2]);
  const thirdIsCol =
    typeof args[2] === "string" &&
    !isOutlierMethodString(args[2]) &&
    !isNumericStatsScalar(args[2]) &&
    !isWhereStringOutliers(args[2]);
  const is4ArgSchema =
    args.length >= 4 &&
    cleanArg0 !== "" &&
    !isWhereStringOutliers(args[0]) &&
    (isOutlierMethodString(args[3]) || isNumericStatsScalar(args[3]) ||
      isWhereStringOutliers(args[3]) || isRecord(args[3]) || Array.isArray(args[3]));

  if (
    (isKnownSchema || is4ArgSchema || thirdIsColRecord) &&
    cleanArg0 !== "" && !isWhereStringOutliers(args[0]) &&
    !isOutlierMethodString(args[0]) && !isNumericStatsScalar(args[0]) &&
    cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1) &&
    !isWhereStringOutliers(args[1]) && !isOutlierMethodString(args[1]) &&
    !isNumericStatsScalar(args[1]) && (thirdIsCol || thirdIsColRecord)
  ) {
    return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    isSwappedMainOrTemp &&
    cleanArg0 !== "" && !isWhereStringOutliers(args[0]) &&
    !isOutlierMethodString(args[0]) && !isNumericStatsScalar(args[0]) &&
    (thirdIsCol || thirdIsColRecord)
  ) {
    return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

const OUTLIERS_REST_KEYS = ["method", "threshold", "maxOutliers", "conditions"] as const;

function assignOutlierTailArg(dynamicMapping: string[], arg: unknown): void {
  if (isOutlierMethodString(arg) && !dynamicMapping.includes("method")) {
    dynamicMapping.push("method");
    return;
  }
  if (isNumericStatsScalar(arg)) {
    if (!dynamicMapping.includes("threshold")) dynamicMapping.push("threshold");
    else if (!dynamicMapping.includes("maxOutliers")) dynamicMapping.push("maxOutliers");
    else if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else pushStatsFallback(dynamicMapping, OUTLIERS_REST_KEYS);
    return;
  }
  if ((Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg) || isWhereStringOutliers(arg)) &&
    !dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
    return;
  }
  if (typeof arg === "string" && !dynamicMapping.includes("method")) {
    dynamicMapping.push("method");
    return;
  }
  if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
    return;
  }
  pushStatsFallback(dynamicMapping, OUTLIERS_REST_KEYS);
}

export function normalizeStatsOutliers(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsOutliers" || scopedKey === "stats.statsOutliers" ||
    methodName === "outliers" || scopedKey === "stats.outliers" ||
    methodName === "outlier" || scopedKey === "stats.outlier"
  ) {
    args = preprocessOutliersArgs(args);
    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      for (let i = 2; i < args.length; i++) {
        assignOutlierTailArg(dynamicMapping, args[i]);
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
