/**
 * db-mcp - Text Split Parameter Mapping Resolution
 *
 * Resolves dynamic positional parameter mapping for text.split / textSplit.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import {
  cleanTextSchemaStr,
  extractSetOrArrayItems,
  getTextQualifiedColParts,
  isTextBooleanArg,
  isTextColIdentifier,
  isTextNumericArg,
  isTextSchemaIdentifier,
} from "./helpers.js";

const SPLIT_WHERE_RE =
  /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i;
const SPLIT_REST_KEYS = [
  "conditions",
  "limit",
  "offset",
  "maxSplits",
  "trim",
] as const;
const SPLIT_POST_LIMIT_KEYS = [
  "offset",
  "maxSplits",
  "trim",
  "conditions",
] as const;

interface SplitPrefixAnalysis {
  hasSwappedSchemaFirstTwo: boolean;
  hasSchemaTableOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasTwoArgQualifiedCol: boolean;
  startIdx: number;
}

function isSplitMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "split" ||
    scopedKey === "text.split" ||
    methodName === "textSplit" ||
    scopedKey === "text.textSplit"
  );
}

function isSplitWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && SPLIT_WHERE_RE.test(v);
}

function hasSplitColumnOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    ("column" in v ||
      "columnName" in v ||
      "column_name" in v ||
      "col" in v ||
      "field" in v)
  );
}

function hasSplitDelimOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    ("delimiter" in v || "delim" in v || "sep" in v || "separator" in v)
  );
}

function checkSplitLeadingSchema(
  args: unknown[],
  hasSwappedSchemaFirstTwo: boolean,
  hasSchemaTableOptionsOnly: boolean,
  hasSchemaTableColOptionsOnly: boolean,
): boolean {
  if (hasSchemaTableOptionsOnly || hasSchemaTableColOptionsOnly) return true;
  if (
    args.length < 4 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string" ||
    cleanTextSchemaStr(args[0]) === cleanTextSchemaStr(args[1]) ||
    typeof args[2] !== "string" ||
    typeof args[3] !== "string"
  ) {
    return false;
  }
  const s0BuiltIn = ["main", "temp"].includes(cleanTextSchemaStr(args[0]));
  const s1BuiltIn = ["main", "temp"].includes(cleanTextSchemaStr(args[1]));
  if (s0BuiltIn !== s1BuiltIn) return true;

  if (!isTextSchemaIdentifier(args[0]) && !isTextSchemaIdentifier(args[1])) {
    return false;
  }
  if (!isTextColIdentifier(args[2]) || isSplitWhereString(args[3])) {
    return false;
  }
  return (
    (!isTextBooleanArg(args[3], true) && !isTextNumericArg(args[3])) ||
    hasSwappedSchemaFirstTwo ||
    !isTextSchemaIdentifier(args[1]) ||
    args.length >= 5
  );
}

function getSplitFirstArgDotParts(
  args: unknown[],
  hasLeadingSchema: boolean,
): string[] {
  if (hasLeadingSchema) return [];
  let rawFirstStr: string | undefined;
  if (typeof args[0] === "string") {
    rawFirstStr = args[0];
  } else {
    const items = extractSetOrArrayItems(args[0]);
    if (items?.length === 1 && typeof items[0] === "string") {
      rawFirstStr = items[0];
    }
  }
  return rawFirstStr !== undefined ? getTextQualifiedColParts(rawFirstStr) : [];
}

function analyzeSplitPrefix(args: unknown[]): SplitPrefixAnalysis {
  const hasSwappedSchemaFirstTwo =
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    ((!isTextSchemaIdentifier(args[0]) && isTextSchemaIdentifier(args[1])) ||
      (!["main", "temp"].includes(cleanTextSchemaStr(args[0])) &&
        ["main", "temp"].includes(cleanTextSchemaStr(args[1]))));

  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    cleanTextSchemaStr(args[0]) !== cleanTextSchemaStr(args[1]) &&
    hasSplitColumnOpt(args[2]) &&
    (["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
      ["main", "temp"].includes(cleanTextSchemaStr(args[1])) ||
      ((isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
        hasSplitDelimOpt(args[2])));

  const hasSchemaTableColOptionsOnly =
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    cleanTextSchemaStr(args[0]) !== cleanTextSchemaStr(args[1]) &&
    typeof args[2] === "string" &&
    hasSplitDelimOpt(args[3]) &&
    (["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
      ["main", "temp"].includes(cleanTextSchemaStr(args[1])) ||
      ((isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
        isTextColIdentifier(args[2])));

  const hasLeadingSchema = checkSplitLeadingSchema(
    args,
    hasSwappedSchemaFirstTwo,
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
  );
  const firstArgDotParts = getSplitFirstArgDotParts(args, hasLeadingSchema);
  const isBuiltInTwoPart =
    firstArgDotParts.length === 2 &&
    ["main", "temp"].includes(cleanTextSchemaStr(firstArgDotParts[0] ?? ""));

  const hasTwoArgQualifiedCol =
    !hasLeadingSchema &&
    !isBuiltInTwoPart &&
    args.length >= 2 &&
    firstArgDotParts.length >= 2 &&
    typeof args[1] === "string" &&
    (args.length === 2 ||
      firstArgDotParts.length >= 3 ||
      typeof args[2] !== "string" ||
      isSplitWhereString(args[2]) ||
      (!isTextColIdentifier(args[1]) &&
        (isTextBooleanArg(args[2], true) || isTextNumericArg(args[2]))));

  let startIdx = 3;
  if (hasSchemaTableOptionsOnly) startIdx = 2;
  else if (hasSchemaTableColOptionsOnly) startIdx = 3;
  else if (hasLeadingSchema) startIdx = 4;
  else if (hasTwoArgQualifiedCol) startIdx = 2;

  return {
    hasSwappedSchemaFirstTwo,
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasLeadingSchema,
    hasTwoArgQualifiedCol,
    startIdx,
  };
}

function appendSplitFallback(
  mapping: string[],
  keys: readonly string[],
): void {
  const fallback = keys.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function buildSplitDynamicMapping(
  args: unknown[],
  info: SplitPrefixAnalysis,
): string[] {
  const schemaTablePair = info.hasSwappedSchemaFirstTwo
    ? ["table", "schema"]
    : ["schema", "table"];
  let dynamicMapping: string[];
  if (info.hasSchemaTableOptionsOnly) dynamicMapping = [...schemaTablePair];
  else if (info.hasSchemaTableColOptionsOnly) {
    dynamicMapping = [...schemaTablePair, "column"];
  } else if (info.hasLeadingSchema) {
    dynamicMapping = [...schemaTablePair, "column", "delimiter"];
  } else if (info.hasTwoArgQualifiedCol) {
    dynamicMapping = ["column", "delimiter"];
  } else {
    dynamicMapping = ["table", "column", "delimiter"];
  }

  for (let i = info.startIdx; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined || arg === null) {
      const candidateKeys = dynamicMapping.includes("limit")
        ? SPLIT_POST_LIMIT_KEYS
        : SPLIT_REST_KEYS;
      appendSplitFallback(dynamicMapping, candidateKeys);
    } else if (
      isTextBooleanArg(arg, true) &&
      !dynamicMapping.includes("trim")
    ) {
      dynamicMapping.push("trim");
    } else if (isTextNumericArg(arg)) {
      if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
      else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
      else if (!dynamicMapping.includes("maxSplits")) {
        dynamicMapping.push("maxSplits");
      } else appendSplitFallback(dynamicMapping, SPLIT_REST_KEYS);
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetOrMap(arg) ||
        isSplitWhereString(arg)) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else {
      appendSplitFallback(dynamicMapping, SPLIT_REST_KEYS);
    }
  }
  return dynamicMapping;
}

export function resolveTextSplitMapping(
  methodName: string,
  scopedKey: string | undefined,
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  if (!isSplitMethod(methodName, scopedKey)) {
    return { args, effectiveParamMapping };
  }

  const info = analyzeSplitPrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasTwoArgQualifiedCol ||
    args.length > 3
  ) {
    return { args, effectiveParamMapping: buildSplitDynamicMapping(args, info) };
  }
  return { args, effectiveParamMapping };
}
