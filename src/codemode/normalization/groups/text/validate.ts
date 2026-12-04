/**
 * db-mcp - Text Validate Positional Normalization
 *
 * Normalizes positional arguments for text.validate / textValidate.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  getTextQualifiedColParts,
  hasTextColumnOpt,
  isTextNumericArg,
  isTextSchemaIdentifier,
  splitUnquotedDots,
} from "./helpers.js";

const VALIDATE_WHERE_RE =
  /(?:^|[a-zA-Z0-9_"'])\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i;
const VALIDATE_PATTERN_RE =
  /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i;
const VALIDATE_CUSTOM_KW_RE = /^(?:custom|regex|regexp)$/i;
const VALIDATE_CUSTOM_PATTERN_KEYS = [
  "customPattern", "custom_pattern", "regex", "regexp",
  "customRegex", "custom_regex", "expr", "expression",
] as const;
const VALIDATE_PATTERN_KEYS = [
  "pattern", "validationType", "validator", "type", "format", "mode", "rule",
] as const;

interface ValidatePrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedCol: boolean;
  hasPositionalPattern: boolean;
  startIdx: number;
  schemaTablePair: [string, string];
}

const isValidateMethod = (m: string, sk: string | undefined, g?: string): boolean =>
  (m === "validate" || m === "textValidate" || sk === "text.validate" || sk === "text.textValidate") &&
  g !== "json" && sk !== "json.validate";

function isValidateWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if ((trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && VALIDATE_WHERE_RE.test(v);
}

const isRegExpValue = (v: unknown): boolean =>
  v instanceof RegExp ||
  Object.prototype.toString.call(v) === "[object RegExp]" ||
  (isRecord(v) && typeof v["source"] === "string" && typeof v["flags"] === "string");

const stripEdgeQuote = (s: string): string => s.trim().replace(/^["'`]|["'`]$/g, "").trim();

const isValidatePatternVal = (v: unknown): boolean =>
  isRegExpValue(v) || (typeof v === "string" && VALIDATE_PATTERN_RE.test(stripEdgeQuote(v)));

const isCustomKeywordStr = (v: unknown): boolean =>
  typeof v === "string" && VALIDATE_CUSTOM_KW_RE.test(stripEdgeQuote(v));

const isCustomArgToken = (v: unknown): boolean =>
  isRegExpValue(v) ||
  (typeof v === "string" && v.trim() !== "" && !isTextNumericArg(v) && !isValidateWhereString(v));

const hasValidatePatternOpt = (v: unknown): boolean =>
  isRecord(v) && !isRegExpValue(v) &&
  (VALIDATE_CUSTOM_PATTERN_KEYS.some((k) => k in v && (typeof v[k] === "string" || isRegExpValue(v[k]))) ||
    VALIDATE_PATTERN_KEYS.some((k) => k in v && isValidatePatternVal(v[k])));

const hasValidateColumnOpt = (v: unknown): boolean =>
  !isRegExpValue(v) && hasTextColumnOpt(v);

function checkValidateLeadingSchema(
  args: unknown[],
  hasAllowedDots: boolean,
  hasBuiltInSchemaPair: boolean,
  secondArgDotParts: string[],
): boolean {
  if (
    args.length < 4 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string" ||
    !hasAllowedDots ||
    typeof args[2] !== "string" ||
    isCustomKeywordStr(args[2])
  ) {
    return false;
  }
  const fourth = args[3];
  if (hasBuiltInSchemaPair) {
    return (
      typeof fourth === "string" ||
      isRegExpValue(fourth) ||
      ((fourth === undefined || fourth === null) && args.length >= 5)
    );
  }
  if (!isTextSchemaIdentifier(args[0])) return false;
  if (isValidatePatternVal(fourth)) return true;
  if (
    secondArgDotParts.length < 2 &&
    isTextSchemaIdentifier(args[1]) &&
    typeof fourth === "string" &&
    fourth.trim() !== "" &&
    !isValidatePatternVal(args[2]) &&
    !isValidateWhereString(fourth) &&
    !isTextNumericArg(fourth)
  ) {
    return true;
  }
  return (
    (fourth === undefined || fourth === null) &&
    args.length >= 5 &&
    isCustomArgToken(args[4])
  );
}

function isBlankValidateStr(v: unknown): boolean {
  return (
    v === undefined ||
    v === null ||
    (typeof v === "string" && v.trim() === "")
  );
}

function isValidateConditionValue(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    (isRecord(v) && !isRegExpValue(v)) ||
    isSetOrMap(v) ||
    isValidateWhereString(v)
  );
}

function checkValidateOneArgQualifiedCol(
  args: unknown[],
  hasLeadingSchema: boolean,
  qualifiedParts: string[],
): boolean {
  if (hasLeadingSchema || args.length < 2 || qualifiedParts.length < 2) {
    return false;
  }
  const second = args[1];
  if (args.length === 2) {
    return (
      isValidatePatternVal(second) ||
      (isRecord(second) &&
        !hasValidateColumnOpt(second) &&
        hasValidatePatternOpt(second))
    );
  }
  if (isBlankValidateStr(second) && isCustomArgToken(args[2])) return true;
  if (!isValidatePatternVal(second)) return false;

  if (
    qualifiedParts.length !== 2 ||
    typeof second !== "string" ||
    isCustomKeywordStr(second)
  ) {
    return true;
  }
  const third = args[2];
  return !(
    isValidatePatternVal(third) ||
    hasValidatePatternOpt(third) ||
    (isBlankValidateStr(third) && args.length >= 4 && isCustomArgToken(args[3]))
  );
}

function getValidateStartIdx(
  hasSchemaTableOptionsOnly: boolean,
  hasSchemaTableColOptionsOnly: boolean,
  hasLeadingSchema: boolean,
  hasOneArgQualifiedCol: boolean,
  hasPositionalPattern: boolean,
): number {
  if (hasSchemaTableOptionsOnly) return 2;
  if (hasSchemaTableColOptionsOnly) return 3;
  if (hasLeadingSchema) return 4;
  if (hasOneArgQualifiedCol) return hasPositionalPattern ? 2 : 1;
  return 3;
}

function checkValidateSchemaTableOpts(
  args: unknown[],
  hasAllowedDots: boolean,
  hasBuiltInSchemaPair: boolean,
): { optionsOnly: boolean; colOptionsOnly: boolean } {
  const optionsOnly =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    hasAllowedDots &&
    isRecord(args[2]) &&
    !isRegExpValue(args[2]) &&
    (hasBuiltInSchemaPair ||
      (isTextSchemaIdentifier(args[0]) &&
        hasValidateColumnOpt(args[2]) &&
        hasValidatePatternOpt(args[2])));

  const colOptionsOnly =
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    hasAllowedDots &&
    typeof args[2] === "string" &&
    !isCustomKeywordStr(args[2]) &&
    isRecord(args[3]) &&
    !hasValidateColumnOpt(args[3]) &&
    (hasBuiltInSchemaPair ||
      (isTextSchemaIdentifier(args[0]) &&
        cleanTextSchemaStr(args[1]) !== cleanTextSchemaStr(args[2]) &&
        hasValidatePatternOpt(args[3])));

  return { optionsOnly, colOptionsOnly };
}

function analyzeValidatePrefix(args: unknown[]): ValidatePrefixAnalysis {
  const firstArgDotParts =
    typeof args[0] === "string"
      ? splitUnquotedDots(args[0].trim()).filter((p) => p !== "")
      : [];
  const secondArgDotParts =
    typeof args[1] === "string"
      ? splitUnquotedDots(args[1].trim()).filter((p) => p !== "")
      : [];
  const isFirstBuiltIn =
    typeof args[0] === "string" &&
    ["main", "temp"].includes(cleanTextSchemaStr(args[0]));
  const isSecondBuiltIn =
    typeof args[1] === "string" &&
    ["main", "temp"].includes(cleanTextSchemaStr(args[1]));
  const hasBuiltInSchemaPair = isFirstBuiltIn !== isSecondBuiltIn;
  const hasAllowedDots = hasBuiltInSchemaPair
    ? firstArgDotParts.length < 2 || secondArgDotParts.length < 2
    : firstArgDotParts.length < 2;

  const {
    optionsOnly: hasSchemaTableOptionsOnly,
    colOptionsOnly: hasSchemaTableColOptionsOnly,
  } = checkValidateSchemaTableOpts(args, hasAllowedDots, hasBuiltInSchemaPair);

  const hasLeadingSchema =
    hasSchemaTableOptionsOnly ||
    hasSchemaTableColOptionsOnly ||
    checkValidateLeadingSchema(
      args,
      hasAllowedDots,
      hasBuiltInSchemaPair,
      secondArgDotParts,
    );

  const qualifiedParts =
    !hasLeadingSchema && typeof args[0] === "string"
      ? getTextQualifiedColParts(args[0])
      : [];
  const hasOneArgQualifiedCol = checkValidateOneArgQualifiedCol(
    args,
    hasLeadingSchema,
    qualifiedParts,
  );
  const hasPositionalPattern = hasOneArgQualifiedCol
    ? !(
        args.length === 2 &&
        isRecord(args[1]) &&
        !hasValidateColumnOpt(args[1])
      )
    : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;

  return {
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasLeadingSchema,
    hasOneArgQualifiedCol,
    hasPositionalPattern,
    startIdx: getValidateStartIdx(
      hasSchemaTableOptionsOnly,
      hasSchemaTableColOptionsOnly,
      hasLeadingSchema,
      hasOneArgQualifiedCol,
      hasPositionalPattern,
    ),
    schemaTablePair:
      isSecondBuiltIn && !isFirstBuiltIn
        ? ["table", "schema"]
        : ["schema", "table"],
  };
}

function buildValidateInitialMapping(info: ValidatePrefixAnalysis): string[] {
  if (info.hasSchemaTableOptionsOnly) return [...info.schemaTablePair];
  if (info.hasSchemaTableColOptionsOnly) {
    return [...info.schemaTablePair, "column"];
  }
  if (info.hasLeadingSchema) {
    return [...info.schemaTablePair, "column", "pattern"];
  }
  if (info.hasOneArgQualifiedCol) {
    return info.hasPositionalPattern ? ["column", "pattern"] : ["column"];
  }
  return ["table", "column", "pattern"];
}

function appendValidateFallback(
  mapping: string[],
  restKeys: readonly string[],
): void {
  const fallback = restKeys.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function assignValidateTailArg(
  mapping: string[],
  arg: unknown,
  tailAfter: unknown[],
  isCustomPattern: boolean,
  isPatternRegExp: boolean,
  restKeys: readonly string[],
): void {
  if (arg === undefined) {
    const hasLaterCond =
      !isCustomPattern &&
      !mapping.includes("conditions") &&
      tailAfter.some(isValidateConditionValue);
    if (hasLaterCond && !mapping.includes("customPattern")) {
      mapping.push("customPattern");
    } else if (hasLaterCond && !mapping.includes("customFlags")) {
      mapping.push("customFlags");
    } else {
      appendValidateFallback(mapping, restKeys);
    }
    return;
  }
  if (
    isCustomPattern &&
    !isPatternRegExp &&
    (typeof arg === "string" || isRegExpValue(arg)) &&
    !mapping.includes("customPattern")
  ) {
    mapping.push("customPattern");
    return;
  }
  if (isTextNumericArg(arg)) {
    if (!mapping.includes("limit")) mapping.push("limit");
    else if (!mapping.includes("offset")) mapping.push("offset");
    else if (!mapping.includes("maxInvalid")) mapping.push("maxInvalid");
    else appendValidateFallback(mapping, restKeys);
    return;
  }
  if (isValidateConditionValue(arg) && !mapping.includes("conditions")) {
    mapping.push("conditions");
    return;
  }
  if (
    isCustomPattern &&
    typeof arg === "string" &&
    (isPatternRegExp || mapping.includes("customPattern")) &&
    !mapping.includes("customFlags")
  ) {
    mapping.push("customFlags");
    return;
  }
  if (!mapping.includes("conditions")) mapping.push("conditions");
  else appendValidateFallback(mapping, restKeys);
}

function resolveValidateMapping(
  args: unknown[],
  info: ValidatePrefixAnalysis,
): string[] {
  const patternArg = info.hasPositionalPattern
    ? args[info.hasLeadingSchema ? 3 : info.hasOneArgQualifiedCol ? 1 : 2]
    : undefined;
  const isPatternRegExp = isRegExpValue(patternArg);
  const isEmptyCustom =
    info.hasPositionalPattern &&
    isBlankValidateStr(patternArg) &&
    args.length > info.startIdx &&
    isCustomArgToken(args[info.startIdx]);
  const isCustomPattern =
    isPatternRegExp ||
    isEmptyCustom ||
    (typeof patternArg === "string" && isCustomKeywordStr(patternArg));

  const dynamicMapping = buildValidateInitialMapping(info);
  const restKeys = isCustomPattern
    ? isPatternRegExp
      ? ["customFlags", "conditions", "limit", "offset", "maxInvalid"]
      : ["customPattern", "customFlags", "conditions", "limit", "offset", "maxInvalid"]
    : ["conditions", "limit", "offset", "maxInvalid"];

  for (let i = info.startIdx; i < args.length; i++) {
    assignValidateTailArg(
      dynamicMapping,
      args[i],
      args.slice(i + 1),
      isCustomPattern,
      isPatternRegExp,
      restKeys,
    );
  }
  return dynamicMapping;
}

export function normalizeTextValidate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (!isValidateMethod(methodName, scopedKey, groupName)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzeValidatePrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedCol ||
    args.length >= 4
  ) {
    state.effectiveParamMapping = resolveValidateMapping(args, info);
  }
  return undefined;
}
