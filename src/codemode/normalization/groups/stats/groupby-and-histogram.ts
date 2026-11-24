/**
 * db-mcp - Stats GroupBy and Histogram Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  isMainOrTempSchema,
  pushStatsFallback,
} from "./helpers.js";

const isWhereGroupByOrHist = (v: unknown): boolean =>
  typeof v === "string" &&
  !/[;]|--|\/\*/.test(v) &&
  (/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|\s+null\b/i.test(v) ||
    (v.trim().startsWith("{") && v.trim().endsWith("}")) ||
    (v.trim().startsWith("[") && v.trim().endsWith("]")));

const isUnsafeWhereGroupByOrHist = (v: unknown): boolean =>
  typeof v === "string" && /[;]|--|\/\*/.test(v);

const hasGroupOption = (v: unknown): boolean =>
  isRecord(v) &&
  ("groupBy" in v || "group_by" in v || "groupByColumn" in v || "group_by_column" in v ||
    "groupColumn" in v || "group_column" in v || "by" in v || "group" in v);

const isStatWord = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:sum|avg|mean|average|min|minimum|max|maximum|count|cnt|total)$/i.test(
    v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
  );

const isCountStatWord = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:count|cnt)$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim());

const isOrderByWord = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:value|group)$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim());

const isOrderDirWord = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:asc|desc|ascending|descending)$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim());

const isNumericLimitGroupBy = (v: unknown): boolean =>
  (typeof v === "number" && Number.isFinite(v)) ||
  typeof v === "bigint" ||
  (typeof v === "string" && /^\s*-?\d+\s*$/.test(v));

const isCondArgGroupBy = (v: unknown): boolean =>
  Array.isArray(v) ||
  isSetOrMap(v) ||
  isWhereGroupByOrHist(v) ||
  isUnsafeWhereGroupByOrHist(v) ||
  (isRecord(v) && !hasGroupOption(v));

function preprocessGroupByArgs(initialArgs: unknown[]): unknown[] {
  const args = initialArgs;
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isMainOrTemp = isMainOrTempSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isMainOrTempSchema(cleanArg1);
  const isSwappedDottedAttached =
    cleanArg0.includes(".") && !cleanArg1.includes(".") &&
    args.length >= 4 && typeof args[2] === "string" && typeof args[3] === "string" &&
    !isWhereGroupByOrHist(args[2]) && !isUnsafeWhereGroupByOrHist(args[2]) &&
    !isOrderByWord(args[2]) && !isOrderDirWord(args[2]) && !isNumericLimitGroupBy(args[2]) &&
    args.length >= 5 && isStatWord(args[4]);
  const isAttachedSchemaPattern =
    !cleanArg0.includes(".") &&
    !cleanArg1.toLowerCase().startsWith(`${cleanArg0.toLowerCase()}.`) &&
    ((args.length === 3 && hasGroupOption(args[2])) ||
      (args.length >= 4 && typeof args[2] === "string" && typeof args[3] === "string" &&
        !isWhereGroupByOrHist(args[2]) && !isUnsafeWhereGroupByOrHist(args[2]) &&
        !isOrderByWord(args[2]) && !isOrderDirWord(args[2]) && !isNumericLimitGroupBy(args[2]) &&
        ((args.length >= 5 && isStatWord(args[4])) ||
          (isStatWord(args[3]) && (rawTbl.includes(".") || isCountStatWord(args[3]))))));

  if (
    cleanArg0 !== "" && !isWhereGroupByOrHist(args[0]) && !isUnsafeWhereGroupByOrHist(args[0]) &&
    !isStatWord(args[0]) && cleanArg1 !== "" && cleanArg1 !== "*" && cleanArg1 !== "1" &&
    !isMainOrTempSchema(cleanArg1) && !isWhereGroupByOrHist(args[1]) && !isUnsafeWhereGroupByOrHist(args[1]) &&
    !isStatWord(args[1]) && !isOrderByWord(args[1]) && !isOrderDirWord(args[1]) &&
    (isMainOrTemp || isAttachedSchemaPattern)
  ) {
    return [combineSchemaTableIdent(cleanArg0, rawTbl, true), ...args.slice(2)];
  }
  if (
    (isSwappedMainOrTemp || isSwappedDottedAttached) &&
    cleanArg0 !== "" && cleanArg0 !== "*" && cleanArg0 !== "1" &&
    !isWhereGroupByOrHist(args[0]) && !isUnsafeWhereGroupByOrHist(args[0]) &&
    !isStatWord(args[0]) && !isOrderByWord(args[0]) && !isOrderDirWord(args[0])
  ) {
    const combinedTbl = isSwappedDottedAttached
      ? `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`
      : combineSchemaTableIdent(cleanArg1, rawArg0, true);
    return [combinedTbl, ...args.slice(2)];
  }
  if (
    args.length === 3 &&
    typeof args[2] === "string" &&
    isMainOrTempSchema(args[2]) &&
    cleanArg0 !== "" && cleanArg1 !== "" &&
    !isWhereGroupByOrHist(args[0]) && !isUnsafeWhereGroupByOrHist(args[0]) && !isStatWord(args[0]) &&
    !isWhereGroupByOrHist(args[1]) && !isUnsafeWhereGroupByOrHist(args[1]) && !isStatWord(args[1])
  ) {
    return [combineSchemaTableIdent(cleanStatsIdent(args[2]), rawArg0, true), args[1]];
  }
  return args;
}

const isPlainGroupByCol = (v: unknown): boolean =>
  typeof v === "string" && v.trim() !== "" && !isWhereGroupByOrHist(v) &&
  !isUnsafeWhereGroupByOrHist(v) && !isStatWord(v) && !isOrderByWord(v) &&
  !isOrderDirWord(v) && !isNumericLimitGroupBy(v);

const isColOrKeywordGroupBy = (v: unknown): boolean =>
  typeof v === "string" && v.trim() !== "" && !isWhereGroupByOrHist(v) &&
  !isUnsafeWhereGroupByOrHist(v) && !isOrderDirWord(v) && !isNumericLimitGroupBy(v);

const GROUPBY_FALLBACK_ORDER = ["stat", "conditions", "orderBy", "orderDirection", "limit"] as const;

function assignGroupByTailArg(mapping: string[], arg: unknown): void {
  if (isNumericLimitGroupBy(arg) && !mapping.includes("limit")) {
    mapping.push("limit");
    return;
  }
  if (isCondArgGroupBy(arg) && !mapping.includes("conditions")) {
    mapping.push("conditions");
    return;
  }
  if (isStatWord(arg) && !mapping.includes("stat")) {
    mapping.push("stat");
    return;
  }
  if (isOrderByWord(arg) && !mapping.includes("orderBy")) {
    mapping.push("orderBy");
    return;
  }
  if (isOrderDirWord(arg) && !mapping.includes("orderDirection")) {
    mapping.push("orderDirection");
    return;
  }
  pushStatsFallback(mapping, GROUPBY_FALLBACK_ORDER);
}

function resolveGroupByMultiArgMapping(args: unknown[], hasDottedArg0: boolean): string[] {
  const isDottedAndGroupAt0 =
    hasDottedArg0 &&
    (typeof args[1] !== "string" || isWhereGroupByOrHist(args[1]) ||
      isUnsafeWhereGroupByOrHist(args[1]) || isNumericLimitGroupBy(args[1]) || isOrderDirWord(args[1]) ||
      (isOrderByWord(args[1]) && (isOrderDirWord(args[2]) || isNumericLimitGroupBy(args[2]) || isCondArgGroupBy(args[2]))) ||
      (isCountStatWord(args[1]) && (isOrderByWord(args[2]) || isOrderDirWord(args[2]) || isNumericLimitGroupBy(args[2]) || isCondArgGroupBy(args[2]))));
  const hasCanonicalStatAt3 =
    !isDottedAndGroupAt0 && args.length >= 4 && typeof args[1] === "string" && typeof args[2] === "string" &&
    isStatWord(args[3]) && (!isStatWord(args[2]) || isStatWord(args[1]));
  const isStatAt2GroupAt3 =
    !isDottedAndGroupAt0 && !hasCanonicalStatAt3 && args.length >= 4 && typeof args[1] === "string" &&
    isStatWord(args[2]) &&
    (isPlainGroupByCol(args[3]) || (!hasDottedArg0 && !isCountStatWord(args[2]) && isColOrKeywordGroupBy(args[3])));
  const isStatAt1ColsAt2And3 =
    !isDottedAndGroupAt0 && !hasCanonicalStatAt3 && args.length >= 4 && isStatWord(args[1]) &&
    (isPlainGroupByCol(args[2]) || args[2] === "*" || args[2] === "1" || isColOrKeywordGroupBy(args[2])) &&
    (isPlainGroupByCol(args[3]) || (!hasDottedArg0 && !isCountStatWord(args[1]) && isColOrKeywordGroupBy(args[3])));
  const isStatAt1GroupAt2Only =
    !isDottedAndGroupAt0 && !hasCanonicalStatAt3 && args.length >= 3 && !isStatAt1ColsAt2And3 &&
    isStatWord(args[1]) && (hasDottedArg0 || isCountStatWord(args[1])) && isPlainGroupByCol(args[2]);
  const thirdIsOption =
    !isDottedAndGroupAt0 && !hasCanonicalStatAt3 && !isStatAt2GroupAt3 &&
    !isStatAt1ColsAt2And3 && !isStatAt1GroupAt2Only && typeof args[1] === "string" &&
    (isStatWord(args[2]) || isOrderByWord(args[2]) || isOrderDirWord(args[2]) ||
      isNumericLimitGroupBy(args[2]) || isCondArgGroupBy(args[2]));

  const mapping: string[] = isDottedAndGroupAt0
    ? ["table"]
    : isStatAt2GroupAt3
      ? ["table", "valueColumn", "stat", "groupByColumn"]
      : isStatAt1ColsAt2And3
        ? ["table", "stat", "valueColumn", "groupByColumn"]
        : isStatAt1GroupAt2Only
          ? ["table", "stat", "groupByColumn"]
          : thirdIsOption
            ? ["table", "groupByColumn"]
            : ["table", "valueColumn", "groupByColumn"];
  const startIdx = isDottedAndGroupAt0
    ? 1
    : isStatAt2GroupAt3 || isStatAt1ColsAt2And3
      ? 4
      : isStatAt1GroupAt2Only || !thirdIsOption
        ? 3
        : 2;
  for (let i = startIdx; i < args.length; i++) {
    const arg = args[i];
    if (isRecord(arg) && hasGroupOption(arg)) break;
    assignGroupByTailArg(mapping, arg);
  }
  return mapping;
}

const isBucketNum = (v: unknown): boolean =>
  (typeof v === "number" && Number.isFinite(v)) ||
  typeof v === "bigint" ||
  (typeof v === "string" && v.trim() !== "" && !/^0[xbo]/i.test(v.trim()) && Number.isFinite(Number(v.trim())));

function hasHistColOptKey(v: unknown): boolean {
  return (
    isRecord(v) &&
    !("operator" in v || "op" in v || "value" in v || "val" in v || "values" in v) &&
    ("column" in v || "columnName" in v || "column_name" in v || "col" in v ||
      "field" in v || "valueColumn" in v || "value_column" in v ||
      "targetColumn" in v || "target_column" in v)
  );
}

function preprocessHistogramArgs(initialArgs: unknown[]): unknown[] {
  const args = initialArgs;
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const thirdIsCol =
    typeof args[2] === "string" && args[2].trim() !== "" &&
    !isWhereGroupByOrHist(args[2]) && !isUnsafeWhereGroupByOrHist(args[2]) && !isBucketNum(args[2]);
  const isSchemaWithRecord =
    isRecord(args[2]) &&
    (isMainOrTempSchema(cleanArg0) || isMainOrTempSchema(cleanArg1) || hasHistColOptKey(args[2]));
  const isSwappedMainOrTemp = !isMainOrTempSchema(cleanArg0) && isMainOrTempSchema(cleanArg1);

  if (
    cleanArg0 !== "" && !isWhereGroupByOrHist(args[0]) && !isUnsafeWhereGroupByOrHist(args[0]) && !isBucketNum(args[0]) &&
    cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1) && !isWhereGroupByOrHist(args[1]) &&
    !isUnsafeWhereGroupByOrHist(args[1]) && !isBucketNum(args[1]) && (thirdIsCol || isSchemaWithRecord)
  ) {
    return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    isSwappedMainOrTemp && cleanArg0 !== "" && !isWhereGroupByOrHist(args[0]) &&
    !isUnsafeWhereGroupByOrHist(args[0]) && !isBucketNum(args[0]) && (thirdIsCol || isSchemaWithRecord)
  ) {
    return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

export function normalizeStatsGroupByAndHistogram(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsGroupBy" || scopedKey === "stats.statsGroupBy" ||
    methodName === "groupBy" || scopedKey === "stats.groupBy"
  ) {
    args = preprocessGroupByArgs(args);
    const hasDottedArg0 =
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      !/^(?:["'`[])?(?:main|temp)(?:["'`\]])?\.[^.]+$/i.test(args[0].trim()) &&
      !(state.args.length > args.length && typeof state.args[0] === "string" &&
        typeof state.args[1] === "string" && !state.args[1].includes(".") && !state.args[0].includes("."));
    if (args.length === 2) {
      if (hasDottedArg0 && isNumericLimitGroupBy(args[1])) effectiveParamMapping = ["table", "limit"];
      else if (hasDottedArg0 && isCondArgGroupBy(args[1])) effectiveParamMapping = ["table", "conditions"];
      else if (typeof args[1] === "string") effectiveParamMapping = ["table", "groupByColumn"];
    } else if (args.length >= 3) {
      effectiveParamMapping = resolveGroupByMultiArgMapping(args, hasDottedArg0);
    }
  }

  if (
    methodName === "statsHistogram" || scopedKey === "stats.statsHistogram" ||
    methodName === "histogram" || scopedKey === "stats.histogram"
  ) {
    args = preprocessHistogramArgs(args);
    if (
      args.length >= 2 && typeof args[0] === "string" && args[0].includes(".") &&
      (isBucketNum(args[1]) || isWhereGroupByOrHist(args[1]) || isUnsafeWhereGroupByOrHist(args[1]) ||
        Array.isArray(args[1]) || isRecord(args[1]) || isSetOrMap(args[1]))
    ) {
      effectiveParamMapping =
        isWhereGroupByOrHist(args[1]) || isUnsafeWhereGroupByOrHist(args[1]) ||
        Array.isArray(args[1]) || isRecord(args[1]) || isSetOrMap(args[1])
          ? ["table", "conditions", "buckets"]
          : ["table", "buckets", "conditions"];
    } else if (
      args.length >= 3 &&
      (Array.isArray(args[2]) || isRecord(args[2]) || isSetOrMap(args[2]) ||
        isWhereGroupByOrHist(args[2]) || isUnsafeWhereGroupByOrHist(args[2]))
    ) {
      effectiveParamMapping = ["table", "column", "conditions", "buckets"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
