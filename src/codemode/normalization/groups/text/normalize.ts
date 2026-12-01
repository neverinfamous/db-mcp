/**
 * db-mcp - Text Normalize Positional Normalization
 *
 * Normalizes positional arguments for text.normalize / textNormalize.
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

const NORMALIZE_MODE_RE =
  /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i;
const NORMALIZE_WHERE_RE =
  /(?:^|[a-zA-Z0-9_"'])\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i;
const NORMALIZE_MODE_KEYS = [
  "mode",
  "form",
  "normalization",
  "type",
  "operation",
  "action",
  "format",
] as const;
const NORMALIZE_REST_KEYS = ["conditions", "limit", "offset"] as const;

interface NormalizePrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedCol: boolean;
  hasPositionalMode: boolean;
  startIdx: number;
  schemaTablePair: [string, string];
}

function isTextNormalizeMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  return (
    (methodName === "normalize" ||
      methodName === "textNormalize" ||
      scopedKey === "text.normalize" ||
      scopedKey === "text.textNormalize") &&
    groupName !== "vector" &&
    groupName !== "json" &&
    scopedKey !== "vector.normalize" &&
    scopedKey !== "json.normalize"
  );
}

function isNormalizeWhereString(v: unknown): boolean {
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
  return !/[;]|--|\/\*/.test(v) && NORMALIZE_WHERE_RE.test(v);
}

function isNormalizeModeStr(v: unknown): boolean {
  return (
    typeof v === "string" &&
    NORMALIZE_MODE_RE.test(
      v
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim(),
    )
  );
}

function hasNormalizeModeOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    NORMALIZE_MODE_KEYS.some((k) => k in v && isNormalizeModeStr(v[k]))
  );
}

function checkNormalizeLeadingSchema(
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
    isNormalizeModeStr(args[1]) ||
    typeof args[2] !== "string" ||
    isNormalizeModeStr(args[2])
  ) {
    return false;
  }
  if (hasBuiltInSchemaPair) return typeof args[3] === "string";
  if (!isTextSchemaIdentifier(args[0])) return false;
  if (isNormalizeModeStr(args[3])) return true;
  return (
    secondArgDotParts.length < 2 &&
    isTextSchemaIdentifier(args[1]) &&
    typeof args[3] === "string" &&
    args[3].trim() !== "" &&
    !isNormalizeWhereString(args[3]) &&
    !isTextNumericArg(args[3])
  );
}

function checkNormalizeOneArgQualifiedCol(
  args: unknown[],
  hasLeadingSchema: boolean,
  qualifiedParts: string[],
): boolean {
  if (hasLeadingSchema || args.length < 2 || qualifiedParts.length < 2) {
    return false;
  }
  if (args.length === 2) {
    return (
      isNormalizeModeStr(args[1]) ||
      (isRecord(args[1]) &&
        !hasTextColumnOpt(args[1]) &&
        hasNormalizeModeOpt(args[1]))
    );
  }
  return (
    isNormalizeModeStr(args[1]) &&
    !isNormalizeModeStr(args[2]) &&
    !(qualifiedParts.length === 2 && hasNormalizeModeOpt(args[2])) &&
    (qualifiedParts.length >= 3 ||
      isTextNumericArg(args[2]) ||
      isNormalizeWhereString(args[2]) ||
      Array.isArray(args[2]) ||
      isRecord(args[2]) ||
      isSetOrMap(args[2]) ||
      args[2] === undefined ||
      args[2] === null)
  );
}

function getNormalizeStartIdx(
  hasSchemaTableOptionsOnly: boolean,
  hasSchemaTableColOptionsOnly: boolean,
  hasLeadingSchema: boolean,
  hasOneArgQualifiedCol: boolean,
  hasPositionalMode: boolean,
): number {
  if (hasSchemaTableOptionsOnly) return 2;
  if (hasSchemaTableColOptionsOnly) return 3;
  if (hasLeadingSchema) return 4;
  if (hasOneArgQualifiedCol) return hasPositionalMode ? 2 : 1;
  return 3;
}

function checkNormalizeSchemaTableOpts(
  args: unknown[],
  hasAllowedDots: boolean,
  hasBuiltInSchemaPair: boolean,
): { optionsOnly: boolean; colOptionsOnly: boolean } {
  const optionsOnly =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    hasAllowedDots &&
    !isNormalizeModeStr(args[1]) &&
    isRecord(args[2]) &&
    (hasBuiltInSchemaPair ||
      (isTextSchemaIdentifier(args[0]) &&
        hasTextColumnOpt(args[2]) &&
        hasNormalizeModeOpt(args[2])));

  const colOptionsOnly =
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    hasAllowedDots &&
    !isNormalizeModeStr(args[1]) &&
    typeof args[2] === "string" &&
    !isNormalizeModeStr(args[2]) &&
    isRecord(args[3]) &&
    !hasTextColumnOpt(args[3]) &&
    (hasBuiltInSchemaPair ||
      (isTextSchemaIdentifier(args[0]) && hasNormalizeModeOpt(args[3])));

  return { optionsOnly, colOptionsOnly };
}

function analyzeNormalizePrefix(args: unknown[]): NormalizePrefixAnalysis {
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
  } = checkNormalizeSchemaTableOpts(args, hasAllowedDots, hasBuiltInSchemaPair);

  const hasLeadingSchema =
    hasSchemaTableOptionsOnly ||
    hasSchemaTableColOptionsOnly ||
    checkNormalizeLeadingSchema(
      args,
      hasAllowedDots,
      hasBuiltInSchemaPair,
      secondArgDotParts,
    );

  const qualifiedParts =
    !hasLeadingSchema && typeof args[0] === "string"
      ? getTextQualifiedColParts(args[0])
      : [];
  const hasOneArgQualifiedCol = checkNormalizeOneArgQualifiedCol(
    args,
    hasLeadingSchema,
    qualifiedParts,
  );
  const hasPositionalMode = hasOneArgQualifiedCol
    ? isNormalizeModeStr(args[1])
    : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;

  return {
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasLeadingSchema,
    hasOneArgQualifiedCol,
    hasPositionalMode,
    startIdx: getNormalizeStartIdx(
      hasSchemaTableOptionsOnly,
      hasSchemaTableColOptionsOnly,
      hasLeadingSchema,
      hasOneArgQualifiedCol,
      hasPositionalMode,
    ),
    schemaTablePair:
      isSecondBuiltIn && !isFirstBuiltIn
        ? ["table", "schema"]
        : ["schema", "table"],
  };
}

function appendNormalizeFallback(mapping: string[]): void {
  const fallback = NORMALIZE_REST_KEYS.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function buildNormalizeDynamicMapping(
  args: unknown[],
  info: NormalizePrefixAnalysis,
): string[] {
  let dynamicMapping: string[];
  if (info.hasSchemaTableOptionsOnly) {
    dynamicMapping = [...info.schemaTablePair];
  } else if (info.hasSchemaTableColOptionsOnly) {
    dynamicMapping = [...info.schemaTablePair, "column"];
  } else if (info.hasLeadingSchema) {
    dynamicMapping = [...info.schemaTablePair, "column", "mode"];
  } else if (info.hasOneArgQualifiedCol) {
    dynamicMapping = info.hasPositionalMode ? ["column", "mode"] : ["column"];
  } else {
    dynamicMapping = ["table", "column", "mode"];
  }

  for (let i = info.startIdx; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      appendNormalizeFallback(dynamicMapping);
    } else if (isTextNumericArg(arg)) {
      if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
      else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
      else appendNormalizeFallback(dynamicMapping);
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      appendNormalizeFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
}

export function normalizeTextNormalize(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (!isTextNormalizeMethod(methodName, scopedKey, groupName)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzeNormalizePrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedCol ||
    args.length >= 4
  ) {
    state.effectiveParamMapping = buildNormalizeDynamicMapping(args, info);
  }
  return undefined;
}
