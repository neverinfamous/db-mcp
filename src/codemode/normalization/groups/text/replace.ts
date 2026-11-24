/**
 * db-mcp - Text Replace Positional Normalization
 *
 * Normalizes positional arguments for text.replace / textReplace.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  getTextQualifiedColParts,
  hasTextColumnOpt,
  isTextColIdentifier,
  isTextNumericArg,
  isTextQualifiedColRef,
  isTextSchemaIdentifier,
  isTextSinglePartIdent,
} from "./helpers.js";

const REPLACE_WHERE_RE =
  /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i;
const REPLACE_SEARCH_KEYS = [
  "search",
  "searchPattern",
  "find",
  "from",
  "oldText",
] as const;
const REPLACE_VALUE_KEYS = [
  "replacement",
  "replaceWith",
  "replace",
  "with",
  "newText",
  "to",
  "value",
] as const;
const REPLACE_REST_KEYS = ["conditions", "expectedVersion"] as const;

interface ReplacePrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasSchemaTableColOptionsOnly: boolean;
  hasSchemaTableColSearchOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedColOptions: boolean;
  hasTwoArgQualifiedColOptions: boolean;
  hasTwoArgQualifiedCol: boolean;
  startIdx: number;
}

function isReplaceMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "replace" ||
    scopedKey === "text.replace" ||
    methodName === "textReplace" ||
    scopedKey === "text.textReplace"
  );
}

function isReplaceWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      trimmed.includes("{") &&
      trimmed.includes(":")) ||
    (trimmed.startsWith("{") &&
      trimmed.endsWith("}") &&
      trimmed.includes(":"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return (
          parsed.length > 0 &&
          parsed.every((item) => isRecord(item) && Object.keys(item).length > 0)
        );
      }
      return isRecord(parsed) && Object.keys(parsed).length > 0;
    } catch {
      return false;
    }
  }
  return !/[;]|--|\/\*/.test(v) && REPLACE_WHERE_RE.test(v);
}

function hasReplaceSearchOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    REPLACE_SEARCH_KEYS.some((k) => k in v)
  );
}

function hasReplaceValueOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    REPLACE_VALUE_KEYS.some((k) => k in v)
  );
}

function hasSearchOrReplaceOpt(v: unknown): boolean {
  return hasReplaceSearchOpt(v) || hasReplaceValueOpt(v);
}

function isMainOrTempPair(a: string, b: string): boolean {
  return (
    ["main", "temp"].includes(cleanTextSchemaStr(a)) ||
    ["main", "temp"].includes(cleanTextSchemaStr(b))
  );
}

function checkReplaceLeadingSchema(
  args: unknown[],
  hasSchemaTableOptionsOnly: boolean,
  hasSchemaTableColOptionsOnly: boolean,
  hasSchemaTableColSearchOptionsOnly: boolean,
): boolean {
  if (
    hasSchemaTableOptionsOnly ||
    hasSchemaTableColOptionsOnly ||
    hasSchemaTableColSearchOptionsOnly
  ) {
    return true;
  }
  if (
    args.length < 5 ||
    !isTextSinglePartIdent(args[0], false) ||
    !isTextSinglePartIdent(args[1], false) ||
    (!isTextSchemaIdentifier(args[0]) && !isTextSchemaIdentifier(args[1])) ||
    !isTextColIdentifier(args[0], false) ||
    !isTextColIdentifier(args[1], false) ||
    !isTextColIdentifier(args[2], false) ||
    typeof args[3] !== "string" ||
    typeof args[4] !== "string"
  ) {
    return false;
  }
  if (isMainOrTempPair(args[0], args[1]) || !isReplaceWhereString(args[4])) {
    return true;
  }
  return (
    args.length >= 6 &&
    (Array.isArray(args[5]) ||
      isRecord(args[5]) ||
      isSetOrMap(args[5]) ||
      isReplaceWhereString(args[5]))
  );
}

function getReplaceStartIdx(
  hasOneArgQualifiedColOptions: boolean,
  hasSchemaTableOptionsOnly: boolean,
  hasTwoArgQualifiedColOptions: boolean,
  hasSchemaTableColOptionsOnly: boolean,
  hasTwoArgQualifiedCol: boolean,
  hasSchemaTableColSearchOptionsOnly: boolean,
  hasLeadingSchema: boolean,
): number {
  if (hasOneArgQualifiedColOptions) return 1;
  if (hasSchemaTableOptionsOnly || hasTwoArgQualifiedColOptions) return 2;
  if (hasSchemaTableColOptionsOnly || hasTwoArgQualifiedCol) return 3;
  if (hasSchemaTableColSearchOptionsOnly) return 4;
  return hasLeadingSchema ? 5 : 4;
}

function checkReplaceQualifiedColFlags(
  args: unknown[],
  hasLeadingSchema: boolean,
): {
  hasOneArgQualifiedColOptions: boolean;
  hasTwoArgQualifiedColOptions: boolean;
  hasTwoArgQualifiedCol: boolean;
} {
  const s0 = args[0];
  const s1 = args[1];
  const s2 = args[2];
  const s3 = args[3];

  const hasOneArgQualifiedColOptions =
    !hasLeadingSchema &&
    args.length === 2 &&
    typeof s0 === "string" &&
    isTextQualifiedColRef(s0, false) &&
    hasSearchOrReplaceOpt(s1) &&
    !hasTextColumnOpt(s1, true, false);

  const hasTwoArgQualifiedColOptions =
    !hasLeadingSchema &&
    args.length === 3 &&
    typeof s0 === "string" &&
    isTextQualifiedColRef(s0, false) &&
    typeof s1 === "string" &&
    hasReplaceValueOpt(s2) &&
    !hasReplaceSearchOpt(s2) &&
    !hasTextColumnOpt(s2, true, false);

  const hasTwoArgQualifiedCol =
    !hasLeadingSchema &&
    args.length >= 3 &&
    typeof s0 === "string" &&
    isTextQualifiedColRef(s0, false) &&
    typeof s1 === "string" &&
    typeof s2 === "string" &&
    (args.length === 3 ||
      (typeof s3 !== "string" &&
        !(
          isRecord(s3) &&
          (hasSearchOrReplaceOpt(s3) || hasTextColumnOpt(s3, true, false))
        )) ||
      isReplaceWhereString(s3) ||
      (getTextQualifiedColParts(s0, false).length >= 3 &&
        isTextNumericArg(s3)));

  return {
    hasOneArgQualifiedColOptions,
    hasTwoArgQualifiedColOptions,
    hasTwoArgQualifiedCol,
  };
}

function analyzeReplacePrefix(args: unknown[]): ReplacePrefixAnalysis {
  const s0 = args[0];
  const s1 = args[1];
  const s2 = args[2];
  const s3 = args[3];
  const hasMainOrTempFirstTwo =
    typeof s0 === "string" && typeof s1 === "string" && isMainOrTempPair(s0, s1);
  const pairMainOrSchema =
    isTextSinglePartIdent(s0, false) &&
    isTextSinglePartIdent(s1, false) &&
    (hasMainOrTempFirstTwo ||
      isTextSchemaIdentifier(s0) ||
      isTextSchemaIdentifier(s1));

  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    pairMainOrSchema &&
    hasTextColumnOpt(s2, true, false) &&
    (hasMainOrTempFirstTwo || hasSearchOrReplaceOpt(s2));

  const hasSchemaTableColOptionsOnly =
    args.length === 4 &&
    pairMainOrSchema &&
    typeof s2 === "string" &&
    hasReplaceSearchOpt(s3) &&
    !hasTextColumnOpt(s3, true, false) &&
    (hasMainOrTempFirstTwo || isTextColIdentifier(s2, false));

  const hasSchemaTableColSearchOptionsOnly =
    args.length === 5 &&
    pairMainOrSchema &&
    typeof s2 === "string" &&
    typeof s3 === "string" &&
    hasSearchOrReplaceOpt(args[4]) &&
    !hasTextColumnOpt(args[4], true, false) &&
    (hasMainOrTempFirstTwo || isTextColIdentifier(s2, false));

  const hasLeadingSchema = checkReplaceLeadingSchema(
    args,
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasSchemaTableColSearchOptionsOnly,
  );
  const {
    hasOneArgQualifiedColOptions,
    hasTwoArgQualifiedColOptions,
    hasTwoArgQualifiedCol,
  } = checkReplaceQualifiedColFlags(args, hasLeadingSchema);

  return {
    hasSchemaTableOptionsOnly,
    hasSchemaTableColOptionsOnly,
    hasSchemaTableColSearchOptionsOnly,
    hasLeadingSchema,
    hasOneArgQualifiedColOptions,
    hasTwoArgQualifiedColOptions,
    hasTwoArgQualifiedCol,
    startIdx: getReplaceStartIdx(
      hasOneArgQualifiedColOptions,
      hasSchemaTableOptionsOnly,
      hasTwoArgQualifiedColOptions,
      hasSchemaTableColOptionsOnly,
      hasTwoArgQualifiedCol,
      hasSchemaTableColSearchOptionsOnly,
      hasLeadingSchema,
    ),
  };
}

function buildReplaceInitialMapping(info: ReplacePrefixAnalysis): string[] {
  if (info.hasOneArgQualifiedColOptions) return ["column"];
  if (info.hasSchemaTableOptionsOnly) return ["schema", "table"];
  if (info.hasTwoArgQualifiedColOptions) return ["column", "search"];
  if (info.hasSchemaTableColOptionsOnly) return ["schema", "table", "column"];
  if (info.hasSchemaTableColSearchOptionsOnly) {
    return ["schema", "table", "column", "search"];
  }
  if (info.hasLeadingSchema) {
    return ["schema", "table", "column", "search", "replacement"];
  }
  if (info.hasTwoArgQualifiedCol) return ["column", "search", "replacement"];
  return ["table", "column", "search", "replacement"];
}

export function normalizeTextReplace(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (!isReplaceMethod(methodName, scopedKey)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzeReplacePrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedColOptions ||
    info.hasTwoArgQualifiedColOptions ||
    info.hasTwoArgQualifiedCol ||
    args.length > 4
  ) {
    const dynamicMapping = buildReplaceInitialMapping(info);
    for (let i = info.startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isTextNumericArg(arg) && !dynamicMapping.includes("expectedVersion")) {
        dynamicMapping.push("expectedVersion");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = REPLACE_REST_KEYS.find(
          (k) => !dynamicMapping.includes(k),
        );
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    state.effectiveParamMapping = dynamicMapping;
  }
  return undefined;
}
