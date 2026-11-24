/**
 * db-mcp - Text Regex Positional Normalization
 *
 * Normalizes positional arguments for regexExtract and regexMatch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  getTextQualifiedColParts,
  hasTextColumnOpt,
  isTextBooleanArg,
  isTextColIdentifier,
  isTextNumericArg,
  isTextSchemaIdentifier,
  stripTextQuotes,
} from "./helpers.js";

const REGEX_WHERE_OP_RE =
  /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i;
const REGEX_FLAGS_RE = /^[gimsuy]+$/;
const REGEX_EXTRACT_REST_KEYS = [
  "groupIndex",
  "flags",
  "conditions",
  "limit",
  "offset",
  "includeRowData",
] as const;
const REGEX_MATCH_REST_KEYS = [
  "flags",
  "invertMatch",
  "conditions",
  "limit",
  "offset",
  "includeRowData",
] as const;
const REGEX_POST_LIMIT_KEYS = ["offset", "includeRowData", "conditions"] as const;

interface RegexPrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasSwappedBuiltInSchemaTableColOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasDottedColSchemaOptionsOnly: boolean;
  hasTwoArgQualifiedCol: boolean;
  startIdx: number;
}

function isRegexMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  return (
    methodName === "regexExtract" ||
    scopedKey === "text.regexExtract" ||
    (groupName === "text" && methodName === "extract") ||
    scopedKey === "text.extract" ||
    methodName === "regexMatch" ||
    scopedKey === "text.regexMatch" ||
    methodName === "match" ||
    scopedKey === "text.match" ||
    methodName === "regex" ||
    scopedKey === "text.regex"
  );
}

function isRegexExtractMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  return (
    methodName === "regexExtract" ||
    scopedKey === "text.regexExtract" ||
    (groupName === "text" && methodName === "extract") ||
    scopedKey === "text.extract"
  );
}

function isRegexWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && REGEX_WHERE_OP_RE.test(v);
}

function isRegExpValue(v: unknown): boolean {
  return (
    v instanceof RegExp ||
    Object.prototype.toString.call(v) === "[object RegExp]"
  );
}

function isRegexFlagsArg(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const cleaned = stripTextQuotes(v);
  return (
    cleaned.length >= 1 &&
    cleaned.length <= 6 &&
    REGEX_FLAGS_RE.test(cleaned) &&
    new Set(cleaned).size === cleaned.length
  );
}

function hasRegexPatternOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    ("pattern" in v ||
      "regex" in v ||
      "regexp" in v ||
      "expr" in v ||
      "expression" in v)
  );
}

function checkRegexLeadingSchema(
  args: unknown[],
  hasSchemaTableOptionsOnly: boolean,
  hasSchemaTableColOptionsOnly: boolean,
): boolean {
  if (hasSchemaTableOptionsOnly || hasSchemaTableColOptionsOnly) return true;
  if (
    args.length < 4 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string" ||
    cleanTextSchemaStr(args[1]) === "" ||
    typeof args[2] !== "string" ||
    (typeof args[3] !== "string" && !isRegExpValue(args[3]))
  ) {
    return false;
  }
  if (["main", "temp"].includes(cleanTextSchemaStr(args[0]))) return true;
  return (
    isTextSchemaIdentifier(args[0]) &&
    isTextSchemaIdentifier(args[1]) &&
    isTextColIdentifier(args[2]) &&
    !isRegexWhereString(args[3]) &&
    !isTextBooleanArg(args[3], true) &&
    !isTextNumericArg(args[3]) &&
    (!isRegexFlagsArg(args[3]) ||
      (args.length >= 5 && isRegexFlagsArg(args[4])))
  );
}

function checkRegexTwoArgQualifiedCol(
  args: unknown[],
  hasLeadingSchema: boolean,
  hasDottedColSchemaOptionsOnly: boolean,
  firstArgDotParts: string[],
): boolean {
  if (
    hasLeadingSchema ||
    hasDottedColSchemaOptionsOnly ||
    args.length < 2 ||
    firstArgDotParts.length < 2 ||
    (typeof args[1] !== "string" && !isRegExpValue(args[1]))
  ) {
    return false;
  }
  if (
    args.length === 2 ||
    firstArgDotParts.length >= 3 ||
    isRegExpValue(args[1])
  ) {
    return true;
  }
  const nonBuiltInFirst = !["main", "temp"].includes(
    cleanTextSchemaStr(firstArgDotParts[0] ?? ""),
  );
  if (
    nonBuiltInFirst &&
    (!isTextColIdentifier(args[1]) || isRegexWhereString(args[2]))
  ) {
    return true;
  }
  return typeof args[2] !== "string" && !isRegExpValue(args[2]);
}

function analyzeRegexPrefix(args: unknown[]): RegexPrefixAnalysis {
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    hasTextColumnOpt(args[2], true, false) &&
    (["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
      (isTextSchemaIdentifier(args[0]) &&
        isTextSchemaIdentifier(args[1]) &&
        hasRegexPatternOpt(args[2])));

  const hasSwappedBuiltInSchemaTableColOptionsOnly =
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !["main", "temp"].includes(cleanTextSchemaStr(args[0])) &&
    ["main", "temp"].includes(cleanTextSchemaStr(args[1])) &&
    typeof args[2] === "string" &&
    hasRegexPatternOpt(args[3]);

  const hasSchemaTableColOptionsOnly =
    hasSwappedBuiltInSchemaTableColOptionsOnly ||
    (args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(cleanTextSchemaStr(args[1])) &&
      typeof args[2] === "string" &&
      hasRegexPatternOpt(args[3]) &&
      (["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
        (isTextSchemaIdentifier(args[0]) && isTextColIdentifier(args[2]))));

  const hasLeadingSchema = checkRegexLeadingSchema(
    args,
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
  );
  const firstArgDotParts =
    !hasLeadingSchema && typeof args[0] === "string"
      ? getTextQualifiedColParts(args[0])
      : [];

  const hasDottedColSchemaOptionsOnly =
    !hasLeadingSchema &&
    args.length === 3 &&
    firstArgDotParts.length === 2 &&
    typeof args[1] === "string" &&
    isTextSchemaIdentifier(args[1]) &&
    hasRegexPatternOpt(args[2]) &&
    !hasTextColumnOpt(args[2], true, false);

  const hasTwoArgQualifiedCol = checkRegexTwoArgQualifiedCol(
    args,
    hasLeadingSchema,
    hasDottedColSchemaOptionsOnly,
    firstArgDotParts,
  );

  let startIdx = 3;
  if (hasSchemaTableOptionsOnly || hasDottedColSchemaOptionsOnly) startIdx = 2;
  else if (hasSchemaTableColOptionsOnly) startIdx = 3;
  else if (hasLeadingSchema) startIdx = 4;
  else if (hasTwoArgQualifiedCol) startIdx = 2;

  return {
    hasSchemaTableOptionsOnly,
    hasSwappedBuiltInSchemaTableColOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasLeadingSchema,
    hasDottedColSchemaOptionsOnly,
    hasTwoArgQualifiedCol,
    startIdx,
  };
}

function appendRegexFallback(
  mapping: string[],
  keys: readonly string[],
): void {
  const fallback = keys.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function assignRegexTailArg(
  mapping: string[],
  arg: unknown,
  isExtract: boolean,
  restKeys: readonly string[],
): void {
  if (arg === undefined || arg === null) {
    const candidateKeys = mapping.includes("limit")
      ? REGEX_POST_LIMIT_KEYS
      : restKeys;
    appendRegexFallback(mapping, candidateKeys);
    return;
  }
  if (isTextBooleanArg(arg, true)) {
    if (!isExtract && !mapping.includes("invertMatch")) {
      mapping.push("invertMatch");
    } else if (!mapping.includes("includeRowData")) {
      mapping.push("includeRowData");
    } else {
      appendRegexFallback(mapping, restKeys);
    }
    return;
  }
  if (isTextNumericArg(arg)) {
    if (
      isExtract &&
      !mapping.includes("groupIndex") &&
      !mapping.includes("conditions") &&
      !mapping.includes("limit")
    ) {
      mapping.push("groupIndex");
    } else if (!mapping.includes("limit")) {
      mapping.push("limit");
    } else if (!mapping.includes("offset")) {
      mapping.push("offset");
    } else {
      appendRegexFallback(mapping, restKeys);
    }
    return;
  }
  if (
    (Array.isArray(arg) ||
      isRecord(arg) ||
      isSetOrMap(arg) ||
      isRegexWhereString(arg)) &&
    !mapping.includes("conditions")
  ) {
    mapping.push("conditions");
    return;
  }
  if (typeof arg === "string") {
    if (!mapping.includes("flags")) mapping.push("flags");
    else if (!mapping.includes("conditions")) mapping.push("conditions");
    else appendRegexFallback(mapping, restKeys);
    return;
  }
  appendRegexFallback(mapping, restKeys);
}

function buildRegexInitialMapping(info: RegexPrefixAnalysis): string[] {
  if (info.hasSchemaTableOptionsOnly) return ["schema", "table"];
  if (info.hasDottedColSchemaOptionsOnly) return ["column", "schema"];
  if (info.hasSwappedBuiltInSchemaTableColOptionsOnly) {
    return ["table", "schema", "column"];
  }
  if (info.hasSchemaTableColOptionsOnly) return ["schema", "table", "column"];
  if (info.hasLeadingSchema) return ["schema", "table", "column", "pattern"];
  if (info.hasTwoArgQualifiedCol) return ["column", "pattern"];
  return ["table", "column", "pattern"];
}

export function normalizeTextRegex(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (!isRegexMethod(methodName, scopedKey, groupName)) {
    return undefined;
  }

  const { args } = state;
  const isExtract = isRegexExtractMethod(methodName, scopedKey, groupName);
  const info = analyzeRegexPrefix(args);

  if (
    info.hasLeadingSchema ||
    info.hasDottedColSchemaOptionsOnly ||
    info.hasTwoArgQualifiedCol ||
    args.length > 3
  ) {
    const dynamicMapping = buildRegexInitialMapping(info);
    const restKeys = isExtract
      ? REGEX_EXTRACT_REST_KEYS
      : REGEX_MATCH_REST_KEYS;
    for (let i = info.startIdx; i < args.length; i++) {
      assignRegexTailArg(dynamicMapping, args[i], isExtract, restKeys);
    }
    state.effectiveParamMapping = dynamicMapping;
  }
  return undefined;
}
