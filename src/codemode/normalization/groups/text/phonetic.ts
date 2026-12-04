/**
 * db-mcp - Text Phonetic Match Positional Normalization
 *
 * Normalizes positional arguments for text.phoneticMatch / phonetic.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  getTextQualifiedColParts,
  hasTextColumnOpt,
  isTextBooleanArg,
  isTextNumericArg,
  isTextSchemaIdentifier,
  isTextSinglePartIdent,
  stripTextQuotes,
} from "./helpers.js";

const PHONETIC_WHERE_RE =
  /(?:(?:^|[a-zA-Z0-9_"'\])])\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i;
const PHONETIC_ALGO_RE = /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i;
const PHONETIC_REST_KEYS = [
  "algorithm",
  "conditions",
  "limit",
  "offset",
  "includeRowData",
] as const;

interface PhoneticPrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  isSwappedKnownSchema: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedCol: boolean;
  hasPositionalSearch: boolean;
  startIdx: number;
}

function isPhoneticMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "phoneticMatch" ||
    scopedKey === "text.phoneticMatch" ||
    methodName === "phonetic" ||
    scopedKey === "text.phonetic"
  );
}

function isPhoneticWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && PHONETIC_WHERE_RE.test(v);
}

function isPhoneticAlgoStr(v: unknown): boolean {
  return typeof v === "string" && PHONETIC_ALGO_RE.test(v.trim());
}

function isValidPhoneticLimitStr(v: string, afterSlice: unknown[]): boolean {
  if (!isTextNumericArg(v)) return false;
  const n = Number(stripTextQuotes(v));
  if (!Number.isInteger(n) || n < 1 || n > 1000) return false;
  if (typeof afterSlice[0] === "string" && isPhoneticAlgoStr(afterSlice[0])) {
    return false;
  }
  return afterSlice.filter((later) => isTextNumericArg(later)).length < 2;
}

function hasPhoneticSearchOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !("operator" in v || "op" in v) &&
    ("search" in v ||
      "query" in v ||
      "searchTerm" in v ||
      "search_term" in v ||
      "term" in v ||
      "pattern" in v ||
      "text" in v ||
      "value" in v)
  );
}

function checkPhoneticLeadingSchema(args: unknown[]): boolean {
  if (
    args.length < 4 ||
    !isTextSinglePartIdent(args[0]) ||
    !isTextSinglePartIdent(args[1]) ||
    typeof args[2] !== "string" ||
    typeof args[3] !== "string"
  ) {
    return false;
  }
  if (
    ["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
    ["main", "temp"].includes(cleanTextSchemaStr(args[1]))
  ) {
    return true;
  }
  if (
    args.length < 5 ||
    (!isTextSchemaIdentifier(args[0]) && !isTextSchemaIdentifier(args[1]))
  ) {
    return false;
  }
  const tail = args.slice(4);
  const whereOk =
    !isPhoneticWhereString(args[3]) ||
    tail.some(
      (v) =>
        Array.isArray(v) ||
        isRecord(v) ||
        isSetOrMap(v) ||
        isPhoneticWhereString(v),
    );
  const boolOk =
    !isTextBooleanArg(args[3]) || tail.some((v) => isTextBooleanArg(v));
  const limitOk = !isValidPhoneticLimitStr(args[3], tail);
  const algoOk =
    !isPhoneticAlgoStr(args[3]) ||
    (typeof args[4] === "string" && isPhoneticAlgoStr(args[4]));
  return whereOk && boolOk && limitOk && algoOk;
}

function checkPhoneticOneArgQualifiedCol(
  args: unknown[],
  hasLeadingSchema: boolean,
): boolean {
  if (hasLeadingSchema || args.length < 2 || typeof args[0] !== "string") {
    return false;
  }
  const firstArgDotParts = getTextQualifiedColParts(args[0]);
  const isTwoPartBuiltInSchema =
    firstArgDotParts.length === 2 &&
    ["main", "temp"].includes(cleanTextSchemaStr(firstArgDotParts[0] ?? ""));
  if (isTwoPartBuiltInSchema || firstArgDotParts.length < 2) return false;

  if (args.length === 2) {
    return (
      typeof args[1] === "string" ||
      (isRecord(args[1]) &&
        !hasTextColumnOpt(args[1]) &&
        hasPhoneticSearchOpt(args[1]))
    );
  }
  if (typeof args[1] !== "string") return false;
  const third = args[2];
  return (
    (isPhoneticAlgoStr(third) &&
      !(typeof args[3] === "string" && isPhoneticAlgoStr(args[3]))) ||
    typeof third === "number" ||
    typeof third === "bigint" ||
    (typeof third === "string" &&
      isValidPhoneticLimitStr(third, args.slice(3))) ||
    (isTextBooleanArg(third) &&
      !args.slice(3).some((v) => isTextBooleanArg(v))) ||
    isPhoneticWhereString(third) ||
    Array.isArray(third) ||
    (isRecord(third) &&
      !(
        args.length === 3 &&
        !hasTextColumnOpt(third) &&
        hasPhoneticSearchOpt(third)
      )) ||
    third === undefined ||
    third === null
  );
}

function analyzePhoneticPrefix(args: unknown[]): PhoneticPrefixAnalysis {
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    isTextSinglePartIdent(args[0]) &&
    isTextSinglePartIdent(args[1]) &&
    hasTextColumnOpt(args[2]) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));

  const hasSchemaTableColOptionsOnly =
    args.length === 4 &&
    isTextSinglePartIdent(args[0]) &&
    isTextSinglePartIdent(args[1]) &&
    typeof args[2] === "string" &&
    !isPhoneticWhereString(args[2]) &&
    !isTextBooleanArg(args[2]) &&
    !isTextNumericArg(args[2]) &&
    isRecord(args[3]) &&
    !hasTextColumnOpt(args[3]) &&
    hasPhoneticSearchOpt(args[3]) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));

  const isSwappedKnownSchema =
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    ["main", "temp"].includes(cleanTextSchemaStr(args[1])) &&
    !["main", "temp"].includes(cleanTextSchemaStr(args[0]));

  const hasLeadingSchema =
    hasSchemaTableOptionsOnly ||
    hasSchemaTableColOptionsOnly ||
    checkPhoneticLeadingSchema(args);

  const hasOneArgQualifiedCol = checkPhoneticOneArgQualifiedCol(
    args,
    hasLeadingSchema,
  );
  const hasPositionalSearch = hasOneArgQualifiedCol
    ? typeof args[1] === "string"
    : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;

  let startIdx = 3;
  if (hasSchemaTableOptionsOnly) startIdx = 2;
  else if (hasSchemaTableColOptionsOnly) startIdx = 3;
  else if (hasLeadingSchema) startIdx = 4;
  else if (hasOneArgQualifiedCol) startIdx = hasPositionalSearch ? 2 : 1;

  return {
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    isSwappedKnownSchema,
    hasLeadingSchema,
    hasOneArgQualifiedCol,
    hasPositionalSearch,
    startIdx,
  };
}

function appendPhoneticFallback(mapping: string[]): void {
  const fallback = PHONETIC_REST_KEYS.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function buildPhoneticDynamicMapping(
  args: unknown[],
  info: PhoneticPrefixAnalysis,
): string[] {
  const pair: [string, string] = info.isSwappedKnownSchema
    ? ["table", "schema"]
    : ["schema", "table"];
  let dynamicMapping: string[];
  if (info.hasSchemaTableOptionsOnly) dynamicMapping = [...pair];
  else if (info.hasSchemaTableColOptionsOnly)
    dynamicMapping = [...pair, "column"];
  else if (info.hasLeadingSchema)
    dynamicMapping = [...pair, "column", "search"];
  else if (info.hasOneArgQualifiedCol)
    dynamicMapping = info.hasPositionalSearch
      ? ["column", "search"]
      : ["column"];
  else dynamicMapping = ["table", "column", "search"];

  for (let i = info.startIdx; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      appendPhoneticFallback(dynamicMapping);
    } else if (
      isTextBooleanArg(arg) &&
      !dynamicMapping.includes("includeRowData")
    ) {
      dynamicMapping.push("includeRowData");
    } else if (isTextNumericArg(arg)) {
      if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
      else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
      else appendPhoneticFallback(dynamicMapping);
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetOrMap(arg) ||
        isPhoneticWhereString(arg)) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else if (
      typeof arg === "string" &&
      !dynamicMapping.includes("algorithm")
    ) {
      dynamicMapping.push("algorithm");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      appendPhoneticFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
}

export function normalizeTextPhonetic(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (!isPhoneticMethod(methodName, scopedKey)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzePhoneticPrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedCol ||
    args.length >= 4
  ) {
    state.effectiveParamMapping = buildPhoneticDynamicMapping(args, info);
  }
  return undefined;
}
