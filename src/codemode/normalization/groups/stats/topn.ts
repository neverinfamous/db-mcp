/**
 * db-mcp - Stats TopN Positional Normalizer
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
  isStringSetOrArray,
  isStringSetValue,
  markSpeculativeSchema,
  splitUnquotedDotted,
  stripMatchingOuterPair,
} from "./helpers.js";

const isDirectionString = (v: unknown): boolean =>
  typeof v === "string" &&
  ["asc", "desc", "ascending", "descending"].includes(
    v.trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase(),
  );

const isNumericArg = (v: unknown): boolean => isNumericStatsScalar(v, false);

const isStringArray = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every((item) => typeof item === "string");

const isStringSet = (v: unknown): boolean => isStringSetValue(v, true);

function isWhereString(v: unknown): boolean {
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
}

function isSelectColsString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (isDirectionString(v) || isNumericArg(v) || isWhereString(v)) return false;
  const trimmed = v.trim();
  if (
    trimmed === "*" ||
    /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]))*\.\*$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isStringArray(parsed);
    } catch {
      return false;
    }
  }
  return trimmed.includes(",") && !/[;]|--|\/\*/.test(trimmed);
}

const isSelectColsArg = (v: unknown): boolean =>
  isStringSetOrArray(v, true) || isSelectColsString(v);

const isCondArg = (v: unknown): boolean =>
  (Array.isArray(v) && !isStringArray(v)) ||
  (isRecord(v) && !isStringSet(v)) ||
  (isSetOrMap(v) && !isStringSet(v)) ||
  isWhereString(v);

const splitTopNDottedRaw = (raw: string): { table: string; column: string } | null =>
  splitUnquotedDotted(raw, false);

const stripOuterQuotes = (raw: string): string =>
  stripMatchingOuterPair(raw, true);

export function normalizeStatsTopN(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { result } = state;
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsTopN" ||
    scopedKey === "stats.statsTopN" ||
    methodName === "topN" ||
    scopedKey === "stats.topN" ||
    methodName === "top" ||
    scopedKey === "stats.top"
  ) {

    args = preprocessTopNDot0(args, result, {
      isNumericArg,
      isDirectionString,
      isSelectColsArg,
      isCondArg,
      stripOuterQuotes,
      splitTopNDottedRaw,
    });

    if (args.length >= 3 && typeof args[0] === "string" && typeof args[1] === "string") {
      args = combineTopNSchemaTable(args, args[0], args[1], result, {
        isDirectionString,
        isNumericArg,
        isSelectColsString,
        isWhereString,
        isStringSet,
      });
    }

    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      const restKeys = ["n", "orderDirection", "selectColumns", "conditions"];
      for (let i = 2; i < args.length; i++) {
        assignTopNTailArg(dynamicMapping, args, i, restKeys, {
          isNumericArg,
          isDirectionString,
          isSelectColsArg,
          isCondArg,
        });
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

interface TopNDot0Predicates {
  isNumericArg: (v: unknown) => boolean;
  isDirectionString: (v: unknown) => boolean;
  isSelectColsArg: (v: unknown) => boolean;
  isCondArg: (v: unknown) => boolean;
  stripOuterQuotes: (raw: string) => string;
  splitTopNDottedRaw: (raw: string) => { table: string; column: string } | null;
}

interface TopNSchemaPredicates {
  isDirectionString: (v: unknown) => boolean;
  isNumericArg: (v: unknown) => boolean;
  isSelectColsString: (v: unknown) => boolean;
  isWhereString: (v: unknown) => boolean;
  isStringSet: (v: unknown) => boolean;
}

interface TopNTailPredicates {
  isNumericArg: (v: unknown) => boolean;
  isDirectionString: (v: unknown) => boolean;
  isSelectColsArg: (v: unknown) => boolean;
  isCondArg: (v: unknown) => boolean;
}

function markTopNDotSplit(result: Record<string, unknown>, table: string, column: string): void {
  Object.defineProperty(result, "_speculativeDotSplit", {
    value: { table, column },
    enumerable: false,
    configurable: true,
  });
}

function preprocessTopNDot0(
  args: unknown[],
  result: Record<string, unknown>,
  p: TopNDot0Predicates,
): unknown[] {
  if (args.length < 2 || typeof args[0] !== "string") return args;
  const split0 = p.splitTopNDottedRaw(args[0]) ?? p.splitTopNDottedRaw(p.stripOuterQuotes(args[0]));
  if (
    split0 !== null &&
    !isMainOrTempSchema(split0.table) &&
    (p.isNumericArg(args[1]) ||
      (p.isDirectionString(args[1]) && !args.slice(2).some((a) => p.isDirectionString(a))) ||
      p.isSelectColsArg(args[1]) ||
      p.isCondArg(args[1]))
  ) {
    if (typeof args[1] === "string" && p.isDirectionString(args[1])) {
      markTopNDotSplit(result, args[0], args[1]);
    }
    return [split0.table, split0.column, ...args.slice(1)];
  }
  return args;
}

function combineTopNSchemaTable(
  args: unknown[],
  arg0Str: string,
  arg1Str: string,
  result: Record<string, unknown>,
  p: TopNSchemaPredicates,
): unknown[] {
  const rawArg0 = arg0Str.trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = arg1Str.trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isKnownSchema = isMainOrTempSchema(cleanArg0);
  const isSwappedMainOrTemp = !isKnownSchema && isMainOrTempSchema(cleanArg1);
  const split0For3 = splitUnquotedDotted(rawArg0, false) ?? splitUnquotedDotted(stripMatchingOuterPair(rawArg0, true), false);
  const split1 = splitUnquotedDotted(rawTbl, false) ?? splitUnquotedDotted(stripMatchingOuterPair(rawTbl, true), false);
  const thirdIsCol =
    typeof args[2] === "string" &&
    args[2].trim() !== "" &&
    (!p.isDirectionString(args[2]) ||
      (isKnownSchema && split1 === null) ||
      (isSwappedMainOrTemp && split0For3 === null) ||
      /^["'`[].*["'`\]]$/.test(args[2].trim()) ||
      (args.length >= 4 && p.isDirectionString(args[3]))) &&
    !p.isNumericArg(args[2]) && !p.isSelectColsString(args[2]) && !p.isWhereString(args[2]);
  const thirdIsColRecord =
    isRecord(args[2]) && !p.isStringSet(args[2]) && hasSingleColumnOptionKey(args[2]);
  const isPlain0 =
    cleanArg0 !== "" && !p.isWhereString(args[0]) && !p.isNumericArg(args[0]) &&
    !p.isDirectionString(args[0]) && !p.isSelectColsString(args[0]);
  const isPlain1 =
    cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1) && !p.isWhereString(args[1]) &&
    !p.isNumericArg(args[1]) && !p.isDirectionString(args[1]) && !p.isSelectColsString(args[1]);

  if (
    (isKnownSchema || isPlain0) &&
    split1 !== null &&
    (isKnownSchema || cleanArg0.toLowerCase() !== cleanStatsIdent(split1.table).toLowerCase()) &&
    !thirdIsCol && !thirdIsColRecord && !cleanArg0.includes(".") && isPlain0
  ) {
    if (!isKnownSchema) markSpeculativeSchema(result, rawTbl);
    if (typeof args[2] === "string" && p.isDirectionString(args[2])) {
      markTopNDotSplit(result, `"${cleanArg0}"."${cleanArg1.replace(/"/g, '""')}"`, args[2]);
    }
    return [combineSchemaTableIdent(cleanArg0, split1.table), split1.column, ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && split0For3 !== null && !thirdIsCol && !thirdIsColRecord && isPlain0) {
    if (typeof args[2] === "string" && p.isDirectionString(args[2])) {
      markTopNDotSplit(result, `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`, args[2]);
    }
    return [combineSchemaTableIdent(cleanArg1, split0For3.table), split0For3.column, ...args.slice(2)];
  }
  if ((isKnownSchema || isPlain0 || thirdIsColRecord) && isPlain0 && isPlain1 && (thirdIsCol || thirdIsColRecord)) {
    if (!isKnownSchema && !thirdIsColRecord) markSpeculativeSchema(result);
    return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && isPlain0 && (thirdIsCol || thirdIsColRecord)) {
    const useDirect =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
      (/^["'`[].*["'`\]]$/.test(rawArg0) && splitUnquotedDotted(rawArg0, false) === null);
    const combinedTbl = useDirect
      ? `${cleanArg1}.${rawArg0}`
      : `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`;
    return [combinedTbl, ...args.slice(2)];
  }
  return args;
}

function assignTopNTailArg(
  dynamicMapping: string[],
  args: unknown[],
  idx: number,
  restKeys: readonly string[],
  p: TopNTailPredicates,
): void {
  const arg = args[idx];
  if (p.isNumericArg(arg) && !dynamicMapping.includes("n")) {
    dynamicMapping.push("n");
  } else if (p.isDirectionString(arg) && !dynamicMapping.includes("orderDirection")) {
    dynamicMapping.push("orderDirection");
  } else if (p.isSelectColsArg(arg) && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (p.isCondArg(arg) && !dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const remainingArgs = args.slice(idx + 1);
    const reserved = new Set<string>();
    if (remainingArgs.some((a) => p.isNumericArg(a))) reserved.add("n");
    if (remainingArgs.some((a) => p.isDirectionString(a))) reserved.add("orderDirection");
    if (remainingArgs.some((a) => p.isSelectColsArg(a))) reserved.add("selectColumns");
    if (remainingArgs.some((a) => p.isCondArg(a))) reserved.add("conditions");
    const fallback =
      restKeys.find((k) => !dynamicMapping.includes(k) && !reserved.has(k)) ??
      restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}
