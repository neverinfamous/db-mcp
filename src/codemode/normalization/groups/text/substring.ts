/**
 * db-mcp - Text Substring Positional Normalization
 *
 * Normalizes positional arguments for text.substring / substr.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  hasTextColumnOpt,
  isTextColIdentifier,
  isTextNumericArg,
  isTextQualifiedColRef,
  isTextSchemaIdentifier,
  isTextSinglePartIdent,
} from "./helpers.js";

const SUBSTRING_WHERE_RE =
  /(?:^|[a-zA-Z0-9_"')\]])\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i;
const SUBSTRING_START_KEYS = [
  "start",
  "startIndex",
  "start_index",
  "startPos",
  "start_pos",
  "from",
  "index",
  "position",
  "pos",
] as const;
const SUBSTRING_REST_KEYS = ["length", "conditions", "limit", "offset"] as const;

interface SubstringPrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedCol: boolean;
  hasPositionalStart: boolean;
  startIdx: number;
}

function isSubstringMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "substring" ||
    scopedKey === "text.substring" ||
    methodName === "textSubstring" ||
    scopedKey === "text.textSubstring" ||
    methodName === "substr" ||
    scopedKey === "text.substr" ||
    methodName === "textSubstr" ||
    scopedKey === "text.textSubstr"
  );
}

function isSubstringWhereString(v: unknown): boolean {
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
  return !/[;]|--|\/\*/.test(v) && SUBSTRING_WHERE_RE.test(v);
}

function hasSubstringStartOpt(v: unknown): boolean {
  return isRecord(v) && SUBSTRING_START_KEYS.some((k) => k in v);
}

function isTableIdentifierArg(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.trim() !== "" &&
    !isTextNumericArg(v) &&
    !isSubstringWhereString(v)
  );
}

function analyzeSubstringPrefix(args: unknown[]): SubstringPrefixAnalysis {
  const hasMainOrTempPair =
    isTableIdentifierArg(args[0]) &&
    isTableIdentifierArg(args[1]) &&
    ((isTextSinglePartIdent(args[0]) &&
      ["main", "temp"].includes(cleanTextSchemaStr(args[0]))) ||
      (isTextSinglePartIdent(args[1]) &&
        ["main", "temp"].includes(cleanTextSchemaStr(args[1]))));

  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    hasTextColumnOpt(args[2]) &&
    (hasMainOrTempPair ||
      (isTextSinglePartIdent(args[0]) &&
        isTextSinglePartIdent(args[1]) &&
        (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
        hasSubstringStartOpt(args[2])));

  const hasLeadingSchema =
    hasSchemaTableOptionsOnly ||
    (args.length >= 4 &&
      typeof args[2] === "string" &&
      !isTextNumericArg(args[2]) &&
      !isSubstringWhereString(args[2]) &&
      ((hasMainOrTempPair &&
        (isTextNumericArg(args[3]) || isRecord(args[3]))) ||
        (isTextSinglePartIdent(args[0]) &&
          isTextSinglePartIdent(args[1]) &&
          (isTextSchemaIdentifier(args[0]) ||
            isTextSchemaIdentifier(args[1])) &&
          isTextColIdentifier(args[2]) &&
          (isTextNumericArg(args[3]) || hasSubstringStartOpt(args[3])))));

  const hasOneArgQualifiedCol =
    !hasLeadingSchema &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    isTextQualifiedColRef(args[0]) &&
    (isTextNumericArg(args[1]) ||
      (args.length === 2 &&
        isRecord(args[1]) &&
        !hasTextColumnOpt(args[1]) &&
        hasSubstringStartOpt(args[1])));

  const hasPositionalStart = hasOneArgQualifiedCol
    ? isTextNumericArg(args[1])
    : !hasSchemaTableOptionsOnly &&
      (!hasLeadingSchema || isTextNumericArg(args[3]));

  let startIdx = 3;
  if (hasSchemaTableOptionsOnly) startIdx = 2;
  else if (hasLeadingSchema) startIdx = hasPositionalStart ? 4 : 3;
  else if (hasOneArgQualifiedCol) startIdx = hasPositionalStart ? 2 : 1;

  return {
    hasSchemaTableOptionsOnly,
    hasLeadingSchema,
    hasOneArgQualifiedCol,
    hasPositionalStart,
    startIdx,
  };
}

function appendSubstringFallback(mapping: string[]): void {
  const fallback = SUBSTRING_REST_KEYS.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function buildSubstringDynamicMapping(
  args: unknown[],
  info: SubstringPrefixAnalysis,
): string[] {
  let dynamicMapping: string[];
  if (info.hasSchemaTableOptionsOnly) dynamicMapping = ["schema", "table"];
  else if (info.hasLeadingSchema) {
    dynamicMapping = info.hasPositionalStart
      ? ["schema", "table", "column", "start"]
      : ["schema", "table", "column"];
  } else if (info.hasOneArgQualifiedCol) {
    dynamicMapping = info.hasPositionalStart ? ["column", "start"] : ["column"];
  } else {
    dynamicMapping = ["table", "column", "start"];
  }

  for (let i = info.startIdx; i < args.length; i++) {
    const arg = args[i];
    if (
      (arg === undefined || arg === null) &&
      i === info.startIdx &&
      info.hasPositionalStart &&
      !dynamicMapping.includes("length")
    ) {
      dynamicMapping.push("length");
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetOrMap(arg) ||
        isSubstringWhereString(arg)) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else if (isTextNumericArg(arg)) {
      if (
        !dynamicMapping.includes("length") &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("length");
      } else if (!dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (!dynamicMapping.includes("offset")) {
        dynamicMapping.push("offset");
      } else {
        appendSubstringFallback(dynamicMapping);
      }
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      appendSubstringFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
}

export function normalizeTextSubstring(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (!isSubstringMethod(methodName, scopedKey)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzeSubstringPrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedCol ||
    args.length >= 4
  ) {
    state.effectiveParamMapping = buildSubstringDynamicMapping(args, info);
  }
  return undefined;
}
