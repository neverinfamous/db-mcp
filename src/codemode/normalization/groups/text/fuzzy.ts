/**
 * db-mcp - Text Fuzzy Match Positional Normalization
 *
 * Normalizes positional arguments for text.fuzzyMatch / fuzzy.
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

function isFuzzyWhereString(v: unknown): boolean {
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
    /(?:(?:^|[a-zA-Z0-9_"'\])])\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i.test(
      v,
    )
  );
}

function isValidFuzzyMaxDistStr(v: string, afterSlice: unknown[]): boolean {
  if (!isTextNumericArg(v)) return false;
  const n = Number(stripTextQuotes(v));
  if (!Number.isInteger(n) || n < 0 || n > 100) return false;
  if (isTextNumericArg(afterSlice[0]) && afterSlice.slice(1).some((later) => isTextBooleanArg(later))) {
    return false;
  }
  return afterSlice.filter((later) => isTextNumericArg(later)).length < 3;
}

const hasFuzzySearchOpt = (v: unknown): boolean =>
  isRecord(v) &&
  !("operator" in v || "op" in v) &&
  ("search" in v || "query" in v || "searchTerm" in v || "search_term" in v ||
    "term" in v || "pattern" in v || "text" in v || "value" in v);

function resolveFuzzyPrefix(args: unknown[]): { dynamicMapping: string[]; startIdx: number } | undefined {
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    isTextSinglePartIdent(args[0]) && isTextSinglePartIdent(args[1]) &&
    hasTextColumnOpt(args[2]) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));
  const hasSchemaTableColOptionsOnly =
    args.length === 4 &&
    isTextSinglePartIdent(args[0]) && isTextSinglePartIdent(args[1]) &&
    typeof args[2] === "string" && !isFuzzyWhereString(args[2]) &&
    !isTextBooleanArg(args[2]) && !isTextNumericArg(args[2]) &&
    isRecord(args[3]) && !hasTextColumnOpt(args[3]) && hasFuzzySearchOpt(args[3]) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));
  const isSwappedKnownSchema =
    typeof args[0] === "string" && typeof args[1] === "string" &&
    ["main", "temp"].includes(cleanTextSchemaStr(args[1])) &&
    !["main", "temp"].includes(cleanTextSchemaStr(args[0]));
  const hasLeadingSchema =
    hasSchemaTableOptionsOnly || hasSchemaTableColOptionsOnly ||
    (args.length >= 4 &&
      isTextSinglePartIdent(args[0]) && isTextSinglePartIdent(args[1]) &&
      typeof args[2] === "string" && typeof args[3] === "string" &&
      (["main", "temp"].includes(cleanTextSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanTextSchemaStr(args[1])) ||
        (args.length >= 5 && (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
          (!isFuzzyWhereString(args[3]) ||
            args.slice(4).some((v) => Array.isArray(v) || isRecord(v) || isSetOrMap(v) || isFuzzyWhereString(v))) &&
          (!isTextBooleanArg(args[3]) || args.slice(4).some((v) => isTextBooleanArg(v))) &&
          !isValidFuzzyMaxDistStr(args[3], args.slice(4)))));
  const firstArgDotParts =
    !hasLeadingSchema && typeof args[0] === "string" ? getTextQualifiedColParts(args[0]) : [];
  const isTwoPartBuiltInSchema =
    firstArgDotParts.length === 2 && ["main", "temp"].includes(cleanTextSchemaStr(firstArgDotParts[0] ?? ""));
  const hasOneArgQualifiedCol =
    !hasLeadingSchema && !isTwoPartBuiltInSchema && args.length >= 2 && firstArgDotParts.length >= 2 &&
    ((args.length === 2 &&
      (typeof args[1] === "string" || (isRecord(args[1]) && !hasTextColumnOpt(args[1]) && hasFuzzySearchOpt(args[1])))) ||
      (args.length >= 3 && typeof args[1] === "string" &&
        (typeof args[2] === "number" || typeof args[2] === "bigint" ||
          (typeof args[2] === "string" && isValidFuzzyMaxDistStr(args[2], args.slice(3))) ||
          (isTextBooleanArg(args[2]) && !args.slice(3).some((v) => isTextBooleanArg(v))) ||
          isFuzzyWhereString(args[2]) || Array.isArray(args[2]) ||
          (isRecord(args[2]) && !(args.length === 3 && !hasTextColumnOpt(args[2]) && hasFuzzySearchOpt(args[2]))) ||
          args[2] === undefined || args[2] === null)));

  if (!hasLeadingSchema && !hasOneArgQualifiedCol && args.length < 4) return undefined;
  const hasPositionalSearch = hasOneArgQualifiedCol
    ? typeof args[1] === "string"
    : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
  const pair = isSwappedKnownSchema ? ["table", "schema"] : ["schema", "table"];
  return {
    dynamicMapping: hasSchemaTableOptionsOnly
      ? pair
      : hasSchemaTableColOptionsOnly
        ? [...pair, "column"]
        : hasLeadingSchema
          ? [...pair, "column", "search"]
          : hasOneArgQualifiedCol
            ? hasPositionalSearch ? ["column", "search"] : ["column"]
            : ["table", "column", "search"],
    startIdx: hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalSearch ? 2 : 1
            : 3,
  };
}

function assignFuzzyTailArg(
  dynamicMapping: string[],
  arg: unknown,
  totalNumericArgs: number,
  hasBooleanAfter: boolean,
  restKeys: readonly string[],
): void {
  if (arg === undefined) {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  } else if (isTextBooleanArg(arg) && !dynamicMapping.includes("tokenize")) {
    dynamicMapping.push("tokenize");
  } else if (
    (Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg) || isFuzzyWhereString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if (isTextNumericArg(arg)) {
    if (
      !dynamicMapping.includes("maxDistance") &&
      (!dynamicMapping.includes("conditions") || totalNumericArgs >= 3 || hasBooleanAfter)
    ) {
      dynamicMapping.push("maxDistance");
    } else if (!dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (!dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else {
      const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

export function normalizeTextFuzzy(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "fuzzyMatch" || scopedKey === "text.fuzzyMatch" ||
    methodName === "fuzzy" || scopedKey === "text.fuzzy"
  ) {
    const resolved = resolveFuzzyPrefix(args);
    if (resolved !== undefined) {
      const restKeys = ["maxDistance", "tokenize", "conditions", "limit", "offset"];
      const totalNumericArgs = args.slice(resolved.startIdx).filter((v) => isTextNumericArg(v)).length;
      for (let i = resolved.startIdx; i < args.length; i++) {
        const hasBooleanAfter = args.slice(i + 1).some((v) => isTextBooleanArg(v));
        assignFuzzyTailArg(resolved.dynamicMapping, args[i], totalNumericArgs, hasBooleanAfter, restKeys);
      }
      effectiveParamMapping = resolved.dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
