/**
 * db-mcp - Text Advanced Search Positional Normalization
 *
 * Normalizes positional arguments for text.advancedSearch / multiSearch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLikeValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  combineTextIdent,
  getTextQualifiedColParts,
  hasTextColumnOpt,
  isTextBooleanArg,
  isTextNumericArg,
  stripTextQuotes,
} from "./helpers.js";

function isAdvWhereString(v: unknown): boolean {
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

function isAdvTechniquesString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && !trimmed.includes("{")) {
    return true;
  }
  return /^(?:["'`]?(?:exact|fuzzy|phonetic)["'`]?)(\s*,\s*["'`]?(?:exact|fuzzy|phonetic)["'`]?)*$/i.test(
    trimmed,
  );
}

const isAdvTechniquesLikeArg = (v: unknown): boolean =>
  isAdvTechniquesString(v) ||
  isSetLikeValue(v) ||
  (Array.isArray(v) && !(v.length > 0 && isRecord(v[0])));

const hasAdvSearchTermOpt = (v: unknown): boolean =>
  isRecord(v) &&
  ("searchTerm" in v || "search_term" in v || "query" in v ||
    "search" in v || "term" in v || "q" in v || "text" in v || "value" in v);

function isValidAdvFuzzyNumStr(arg2: string, arg3: unknown): boolean {
  if (!isTextNumericArg(arg2)) return false;
  const n2 = Number(stripTextQuotes(arg2));
  if (n2 < 0 || n2 > 100) return false;
  if (n2 > 1 && isTextNumericArg(arg3)) {
    const n3 = Number(stripTextQuotes(String(arg3)));
    if (n3 > 0 && n3 < 1) return false;
  }
  return true;
}

function preprocessAdvSchemaArgs(initialArgs: unknown[]): {
  args: unknown[];
  wasSchemaCombined: boolean;
} {
  if (initialArgs.length < 3 || typeof initialArgs[0] !== "string" || typeof initialArgs[1] !== "string") {
    return { args: initialArgs, wasSchemaCombined: false };
  }
  const rawArg0 = initialArgs[0].trim();
  const cleanArg0 = cleanTextSchemaStr(rawArg0);
  const rawTbl = initialArgs[1].trim();
  const cleanArg1 = cleanTextSchemaStr(rawTbl);
  const isMainOrTemp = cleanArg0 === "main" || cleanArg0 === "temp";
  const isQuotedArg0 = /^["'`[].*["'`\]]$/.test(rawArg0);
  const isSwappedMainOrTemp =
    !isMainOrTemp && (cleanArg1 === "main" || cleanArg1 === "temp") &&
    cleanArg0 !== "" && (!cleanArg0.includes(".") || isQuotedArg0);
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const isSchemaId1 = cleanArg1 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1);
  const has5thTech = initialArgs.length >= 5 && isAdvTechniquesLikeArg(initialArgs[4]);
  const hasTrailingPosStr =
    initialArgs.length >= 4 &&
    typeof initialArgs[2] === "string" &&
    typeof initialArgs[3] === "string" &&
    (has5thTech ||
      (!isAdvTechniquesString(initialArgs[3]) && !isAdvWhereString(initialArgs[3]) &&
        !isTextBooleanArg(initialArgs[3]) && !isTextNumericArg(initialArgs[3])));

  const isSchemaFirstCall =
    cleanArg1 !== "" && cleanArg1 !== "main" && cleanArg1 !== "temp" &&
    ((initialArgs.length === 3 && isRecord(initialArgs[2]) &&
      ((isMainOrTemp && (hasTextColumnOpt(initialArgs[2]) || hasAdvSearchTermOpt(initialArgs[2]))) ||
        (isSchemaId && hasTextColumnOpt(initialArgs[2]) && hasAdvSearchTermOpt(initialArgs[2])))) ||
      (initialArgs.length === 4 && typeof initialArgs[2] === "string" &&
        isRecord(initialArgs[3]) && hasAdvSearchTermOpt(initialArgs[3]) && (isMainOrTemp || isSchemaId)) ||
      (hasTrailingPosStr && (isMainOrTemp || (initialArgs.length >= 5 && isSchemaId))));

  if (isSchemaFirstCall) {
    return { args: [combineTextIdent(initialArgs[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim(), rawTbl), ...initialArgs.slice(2)], wasSchemaCombined: true };
  }
  const isSwappedCall =
    (isSwappedMainOrTemp || (initialArgs.length >= 5 && !isSchemaId && isQuotedArg0 && isSchemaId1)) &&
    ((initialArgs.length === 3 && isRecord(initialArgs[2]) && (hasTextColumnOpt(initialArgs[2]) || hasAdvSearchTermOpt(initialArgs[2]))) ||
      (initialArgs.length === 4 && typeof initialArgs[2] === "string" && isRecord(initialArgs[3]) && hasAdvSearchTermOpt(initialArgs[3])) ||
      hasTrailingPosStr);
  if (isSwappedCall) {
    return { args: [combineTextIdent(initialArgs[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim(), rawArg0), ...initialArgs.slice(2)], wasSchemaCombined: true };
  }
  return { args: initialArgs, wasSchemaCombined: false };
}

function hasAdvQualifiedColPrefix(args: unknown[], wasSchemaCombined: boolean): boolean {
  const rawFirstAdvArg = typeof args[0] === "string" ? args[0].trim() : "";
  if (rawFirstAdvArg === "") return false;
  const firstArgDotParts = getTextQualifiedColParts(rawFirstAdvArg);
  const effectiveParts =
    firstArgDotParts.length >= 2 &&
    rawFirstAdvArg.startsWith('"') &&
    firstArgDotParts.length === 2 &&
    !(args.length === 2 || typeof args[2] !== "string")
      ? [rawFirstAdvArg]
      : firstArgDotParts;
  const isTwoPartMainOrTemp =
    effectiveParts.length === 2 &&
    ["main", "temp"].includes(cleanTextSchemaStr(effectiveParts[0] ?? ""));
  if ((wasSchemaCombined && effectiveParts.length < 3) || isTwoPartMainOrTemp || args.length < 2 || effectiveParts.length < 2) {
    return false;
  }
  if (args.length === 2) {
    return (
      typeof args[1] === "string" ||
      (isRecord(args[1]) && !hasTextColumnOpt(args[1]) && hasAdvSearchTermOpt(args[1]))
    );
  }
  if (effectiveParts.length >= 3) return true;
  if (typeof args[1] !== "string" || (args.length >= 4 && isAdvTechniquesLikeArg(args[3]))) return false;
  return (
    isAdvTechniquesString(args[2]) ||
    typeof args[2] === "number" ||
    typeof args[2] === "bigint" ||
    typeof args[2] === "boolean" ||
    (args.length > 3 &&
      typeof args[2] === "string" &&
      (isTextBooleanArg(args[2]) || isValidAdvFuzzyNumStr(args[2], args[3]))) ||
    isAdvWhereString(args[2]) ||
    Array.isArray(args[2]) ||
    isSetLikeValue(args[2]) ||
    (isRecord(args[2]) && !hasTextColumnOpt(args[2]) && !hasAdvSearchTermOpt(args[2])) ||
    args[2] === undefined ||
    args[2] === null
  );
}

interface AdvAssignedFlags {
  techniques: boolean;
  fuzzyThreshold: boolean;
  limit: boolean;
  offset: boolean;
  includeFacets: boolean;
  conditions: boolean;
}

function assignAdvNumericArg(
  arg: number | bigint | string,
  hasLaterNumeric: boolean,
  flags: AdvAssignedFlags,
  markAssigned: (slot: string) => void,
): void {
  const numVal =
    typeof arg === "number"
      ? arg
      : typeof arg === "bigint"
        ? Number(arg)
        : Number(arg.trim());
  if (
    !flags.fuzzyThreshold &&
    (numVal < 1 || !Number.isInteger(numVal) || (flags.techniques && !flags.limit && numVal <= 1 && (!flags.conditions || hasLaterNumeric)))
  ) {
    markAssigned("fuzzyThreshold");
  } else if (!flags.limit) {
    markAssigned("limit");
  } else if (!flags.offset) {
    markAssigned("offset");
  } else if (!flags.includeFacets && (numVal === 0 || numVal === 1)) {
    markAssigned("includeFacets");
  } else {
    markAssigned("fuzzyThreshold");
  }
}

function assignAdvTailArg(
  args: unknown[],
  i: number,
  dynamicMapping: string[],
  flags: AdvAssignedFlags,
  restKeys: readonly string[],
  markAssigned: (slot: string) => void,
): void {
  const arg = args[i];
  if (arg === undefined) {
    const nextSlot = restKeys.find((k) => !dynamicMapping.includes(k));
    if (nextSlot !== undefined) markAssigned(nextSlot);
  } else if (Array.isArray(arg) || isSetLikeValue(arg)) {
    if (Array.isArray(arg) && arg.length > 0 && isRecord(arg[0]) && !flags.conditions) {
      markAssigned("conditions");
    } else {
      markAssigned("techniques");
    }
  } else if (isTextBooleanArg(arg) && !flags.includeFacets) {
    markAssigned("includeFacets");
  } else if (isTextNumericArg(arg)) {
    const numArg = typeof arg === "number" || typeof arg === "bigint" || typeof arg === "string" ? arg : 0;
    assignAdvNumericArg(numArg, args.slice(i + 1).some((later) => isTextNumericArg(later)), flags, markAssigned);
  } else if (typeof arg === "string") {
    if (isAdvTechniquesString(arg) || !flags.techniques) {
      if (!isAdvTechniquesString(arg) && isAdvWhereString(arg) && !flags.conditions) {
        markAssigned("conditions");
      } else {
        markAssigned("techniques");
      }
    } else {
      markAssigned("conditions");
    }
  } else if (isRecord(arg)) {
    markAssigned("conditions");
  } else if (!flags.techniques) {
    markAssigned("techniques");
  } else {
    markAssigned(!flags.includeFacets ? "includeFacets" : "conditions");
  }
}

function buildAdvDynamicMapping(args: unknown[], hasOneArgQualifiedCol: boolean): string[] {
  const hasPositionalSearchTerm = !hasOneArgQualifiedCol || typeof args[1] === "string";
  const dynamicMapping: string[] = hasOneArgQualifiedCol
    ? hasPositionalSearchTerm ? ["column", "searchTerm"] : ["column"]
    : ["table", "column", "searchTerm"];
  const startIdx = hasOneArgQualifiedCol ? (hasPositionalSearchTerm ? 2 : 1) : 3;
  const flags: AdvAssignedFlags = {
    techniques: false,
    fuzzyThreshold: false,
    limit: false,
    offset: false,
    includeFacets: false,
    conditions: false,
  };
  const markAssigned = (slot: string): void => {
    dynamicMapping.push(slot);
    if (slot === "techniques") flags.techniques = true;
    else if (slot === "fuzzyThreshold") flags.fuzzyThreshold = true;
    else if (slot === "conditions") flags.conditions = true;
    else if (slot === "limit") flags.limit = true;
    else if (slot === "offset") flags.offset = true;
    else if (slot === "includeFacets") flags.includeFacets = true;
  };
  const restKeys = ["techniques", "fuzzyThreshold", "conditions", "limit", "offset", "includeFacets"];
  for (let i = startIdx; i < args.length; i++) {
    assignAdvTailArg(args, i, dynamicMapping, flags, restKeys, markAssigned);
  }
  return dynamicMapping;
}

export function normalizeTextAdvancedSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (methodName === "advancedSearch" || scopedKey === "text.advancedSearch" ||
      (groupName === "text" && methodName === "search") || scopedKey === "text.search" ||
      methodName === "multiSearch" || scopedKey === "text.multiSearch") &&
    args.length >= 2
  ) {
    const pre = preprocessAdvSchemaArgs(args);
    args = pre.args;
    const hasOneArgQualifiedCol = hasAdvQualifiedColPrefix(args, pre.wasSchemaCombined);
    if (hasOneArgQualifiedCol || args.length >= 4) {
      effectiveParamMapping = buildAdvDynamicMapping(args, hasOneArgQualifiedCol);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
