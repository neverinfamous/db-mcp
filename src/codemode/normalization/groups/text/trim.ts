/**
 * db-mcp - Text Trim Positional Normalization
 *
 * Normalizes positional arguments for text.trim / textTrim.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  hasTextColumnOpt,
  isTextNumericArg,
  isTextQualifiedColRef,
  isTextSchemaIdentifier,
  isTextSinglePartIdent,
  stripTextQuotes,
} from "./helpers.js";

const TRIM_MODE_RE =
  /^(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim_start|trimstart|trim_end|trimend|trim_left|trimleft|trim_right|trimright|all|sides)$/;
const TRIM_WHERE_RE =
  /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i;
const TRIM_OPT_KEYS = [
  "mode",
  "side",
  "direction",
  "trimMode",
  "type",
  "characters",
  "chars",
  "char",
  "trimChars",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
] as const;
const TRIM_REST_KEYS = [
  "mode",
  "characters",
  "conditions",
  "limit",
  "offset",
] as const;

interface TrimPrefixAnalysis {
  hasSchemaTableOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasOneArgQualifiedCol: boolean;
  startIdx: number;
}

function isTrimMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "trim" ||
    scopedKey === "text.trim" ||
    methodName === "textTrim" ||
    scopedKey === "text.textTrim"
  );
}

function isTrimModeStr(v: unknown): boolean {
  return (
    typeof v === "string" &&
    TRIM_MODE_RE.test(
      stripTextQuotes(v).toLowerCase().replace(/[\s-]+/g, "_"),
    )
  );
}

function isTrimWhereString(v: unknown): boolean {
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
  return !/[;]|--|\/\*/.test(v) && TRIM_WHERE_RE.test(v);
}

function hasTrimOpt(v: unknown): boolean {
  return (
    isRecord(v) &&
    !isBinaryOrDateValue(v) &&
    TRIM_OPT_KEYS.some((k) => k in v)
  );
}

function checkTrimLeadingSchema(
  args: unknown[],
  hasSchemaTableOptionsOnly: boolean,
): boolean {
  if (hasSchemaTableOptionsOnly) return true;
  if (
    args.length < 3 ||
    !isTextSinglePartIdent(args[0], false) ||
    !isTextSinglePartIdent(args[1], false) ||
    typeof args[2] !== "string" ||
    isTrimWhereString(args[2])
  ) {
    return false;
  }
  const hasBuiltIn =
    ["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
    ["main", "temp"].includes(cleanTextSchemaStr(args[1]));
  if (hasBuiltIn && (args.length >= 4 || !isTrimModeStr(args[2]))) {
    return true;
  }
  return (
    args.length >= 4 &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
    !isTrimModeStr(args[2]) &&
    (isTrimModeStr(args[3]) ||
      hasTrimOpt(args[3]) ||
      isTrimWhereString(args[3]) ||
      isTextNumericArg(args[3]))
  );
}

function analyzeTrimPrefix(args: unknown[]): TrimPrefixAnalysis {
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    isTextSinglePartIdent(args[0], false) &&
    isTextSinglePartIdent(args[1], false) &&
    hasTextColumnOpt(args[2], true, false) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));

  const hasLeadingSchema = checkTrimLeadingSchema(
    args,
    hasSchemaTableOptionsOnly,
  );

  const hasOneArgQualifiedCol =
    !hasLeadingSchema &&
    args.length >= 1 &&
    typeof args[0] === "string" &&
    isTextQualifiedColRef(args[0], false) &&
    (args.length === 1 ||
      (typeof args[1] !== "string" && !hasTextColumnOpt(args[1], true, false)) ||
      isTrimModeStr(args[1]) ||
      isTrimWhereString(args[1]) ||
      isTextNumericArg(args[1]));

  let startIdx = 2;
  if (hasSchemaTableOptionsOnly) startIdx = 2;
  else if (hasLeadingSchema) startIdx = 3;
  else if (hasOneArgQualifiedCol) startIdx = 1;

  return {
    hasSchemaTableOptionsOnly,
    hasLeadingSchema,
    hasOneArgQualifiedCol,
    startIdx,
  };
}

function appendTrimFallback(mapping: string[]): void {
  const fallback = TRIM_REST_KEYS.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function assignTrimTailArg(
  mapping: string[],
  arg: unknown,
  hasLaterConditionsArg: boolean,
): void {
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (mapping.includes("characters") && isTextNumericArg(arg))
  ) {
    if (!mapping.includes("limit")) mapping.push("limit");
    else if (!mapping.includes("offset")) mapping.push("offset");
    else appendTrimFallback(mapping);
    return;
  }
  if (
    (Array.isArray(arg) ||
      isRecord(arg) ||
      isSetOrMap(arg) ||
      (isTrimWhereString(arg) &&
        (mapping.includes("characters") || !hasLaterConditionsArg))) &&
    !mapping.includes("conditions")
  ) {
    mapping.push("conditions");
    return;
  }
  if (typeof arg === "string") {
    if (!mapping.includes("mode")) mapping.push("mode");
    else if (!mapping.includes("characters")) mapping.push("characters");
    else if (!mapping.includes("conditions")) mapping.push("conditions");
    else appendTrimFallback(mapping);
    return;
  }
  appendTrimFallback(mapping);
}

export function normalizeTextTrim(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (!isTrimMethod(methodName, scopedKey)) {
    return undefined;
  }

  const { args } = state;
  const info = analyzeTrimPrefix(args);
  if (
    info.hasLeadingSchema ||
    info.hasOneArgQualifiedCol ||
    args.length >= 3
  ) {
    let dynamicMapping: string[];
    if (info.hasSchemaTableOptionsOnly) dynamicMapping = ["schema", "table"];
    else if (info.hasLeadingSchema) {
      dynamicMapping = ["schema", "table", "column"];
    } else if (info.hasOneArgQualifiedCol) dynamicMapping = ["column"];
    else dynamicMapping = ["table", "column"];

    for (let i = info.startIdx; i < args.length; i++) {
      const hasLaterConditionsArg = args
        .slice(i + 1)
        .some(
          (next) =>
            Array.isArray(next) ||
            isRecord(next) ||
            isSetOrMap(next) ||
            isTrimWhereString(next),
        );
      assignTrimTailArg(dynamicMapping, args[i], hasLaterConditionsArg);
    }
    state.effectiveParamMapping = dynamicMapping;
  }
  return undefined;
}
