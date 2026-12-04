/**
 * db-mcp - Stats Basic and Count Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isMapLikeValue, isSetLikeValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  hasSingleColumnOptionKey,
  isMainOrTempSchema,
  markSpeculativeSchema,
} from "./helpers.js";

const isWhereBasicString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && (trimmed.includes("{") || trimmed === "[]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/^["'`[].*["'`\]]$/.test(trimmed) &&
    /[=<>!;]|--|\/\*|\b(?:is|not|in|like|glob|between|and|or|null)\b/i.test(trimmed)
  );
};

const unwrapSingleBasicStr = (v: unknown): unknown => {
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === "string") return v[0];
  if (isSetLikeValue(v)) {
    const arr = Array.from(v);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  }
  return v;
};

function isBasicConditionCandidate(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    isSetLikeValue(v) ||
    isMapLikeValue(v) ||
    (isRecord(v) && !hasSingleColumnOptionKey(v)) ||
    isWhereBasicString(v)
  );
}

function preprocessStatsBasicArgs(
  initialArgs: unknown[],
  result: Record<string, unknown>,
): unknown[] {
  const args = initialArgs.map(unwrapSingleBasicStr);
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(args[0]);
  const rawArg1 = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawArg1);

  if (
    (isMainOrTempSchema(cleanArg0) || (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && !isWhereBasicString(args[0]))) &&
    cleanArg1 !== "" &&
    !isMainOrTempSchema(cleanArg1) &&
    !isWhereBasicString(args[1]) &&
    ((typeof args[2] === "string" && args[2].trim() !== "" && !isWhereBasicString(args[2]) &&
      (isMainOrTempSchema(cleanArg0) || /^["'`[].*["'`\]]$/.test(args[2].trim()) || !/\s/.test(args[2].trim()))) ||
      (args.length === 3 && hasSingleColumnOptionKey(args[2])))
  ) {
    if (!isMainOrTempSchema(cleanArg0) && !hasSingleColumnOptionKey(args[2])) {
      markSpeculativeSchema(result);
    }
    return [combineSchemaTableIdent(cleanArg0, rawArg1), ...args.slice(2)];
  }
  if (
    isMainOrTempSchema(cleanArg1) &&
    cleanArg0 !== "" &&
    !isMainOrTempSchema(cleanArg0) &&
    (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0)) &&
    !isWhereBasicString(args[0]) &&
    ((typeof args[2] === "string" && !isWhereBasicString(args[2])) ||
      (args.length === 3 && hasSingleColumnOptionKey(args[2])))
  ) {
    return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  if (
    args.length === 3 &&
    typeof args[2] === "string" &&
    isMainOrTempSchema(args[2]) &&
    cleanArg0 !== "" &&
    (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0)) &&
    !isWhereBasicString(args[0]) &&
    !isWhereBasicString(args[1])
  ) {
    return [combineSchemaTableIdent(cleanStatsIdent(args[2]), rawArg0), args[1]];
  }
  return args;
}

function resolveStatsBasicMapping(
  args: unknown[],
  currentMapping: string[],
): string[] {
  if (args.length === 2 && typeof args[0] === "string" && args[0].includes(".") && isBasicConditionCandidate(args[1])) {
    return ["table", "conditions"];
  }
  if (args.length >= 3 && isBasicConditionCandidate(args[1]) && typeof args[2] === "string" && !isWhereBasicString(args[2])) {
    return ["table", "conditions", "column"];
  }
  return currentMapping;
}

const isBoolLikeCount = (v: unknown): boolean =>
  typeof v === "boolean" || v === 1 || v === 0 || v === 1n || v === 0n ||
  (typeof v === "string" &&
    /^(?:true|false|1|0|yes|no|on|off)$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim()));

const isWhereCountString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && (trimmed.includes("{") || trimmed === "[]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v);
};

const isUnsafeWhereCount = (v: unknown): boolean =>
  typeof v === "string" &&
  (/[;]|--|\/\*/.test(v) || /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v));

const unwrapSingleColCandidate = (v: unknown): unknown => {
  if (Array.isArray(v) && v.length === 1) return v[0];
  if (isSetLikeValue(v)) {
    const arr = Array.from(v);
    if (arr.length === 1) return arr[0];
  }
  return v;
};

const isColumnLikeCount = (v: unknown): boolean => {
  const candidate = unwrapSingleColCandidate(v);
  if (typeof candidate !== "string") return false;
  const trimmed = candidate.trim();
  if (trimmed === "*") return true;
  if (isWhereCountString(trimmed) || isBoolLikeCount(trimmed)) return false;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.length >= 2 &&
      !trimmed.slice(1, -1).includes("[") && !trimmed.slice(1, -1).includes("]") &&
      !trimmed.includes("{") && !trimmed.includes("}"))
  ) {
    return true;
  }
  if (/^[a-zA-Z_.][a-zA-Z0-9_.-]*\.\*$/.test(trimmed)) return true;
  return trimmed !== "." && /^[a-zA-Z_.][a-zA-Z0-9_.-]*$/.test(trimmed);
};

const isWhereCondCount = (v: unknown): boolean =>
  !isColumnLikeCount(v) &&
  (Array.isArray(v) || isRecord(v) || isSetLikeValue(v) || isMapLikeValue(v) || isWhereCountString(v));

function preprocessCountArgs(
  initialArgs: unknown[],
  result: Record<string, unknown>,
  isStatsCount: boolean,
): { args: unknown[]; useSchemaSlot: boolean } {
  let args = initialArgs;
  if (typeof unwrapSingleColCandidate(args[0]) === "string") {
    args = [unwrapSingleColCandidate(args[0]), ...args.slice(1)];
  }
  if (
    args.length >= 4 &&
    typeof args[0] === "string" &&
    isBoolLikeCount(args[1]) &&
    typeof args[2] === "string" &&
    !isBoolLikeCount(args[2]) &&
    !isWhereCountString(args[2]) &&
    !isUnsafeWhereCount(args[2]) &&
    args.slice(3).some(isColumnLikeCount)
  ) {
    args = [args[0], args[2], args[1], ...args.slice(3)];
  }
  if (typeof args[0] !== "string" || typeof args[1] !== "string") {
    return { args, useSchemaSlot: false };
  }
  const arg0Str = args[0];
  const arg1Str = args[1];
  const rawArg0Str = arg0Str.trim();
  const cleanArg0 = cleanStatsIdent(rawArg0Str);
  const rawTbl = arg1Str.trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const lastArg = args[args.length - 1];
  const hasExplicitSchemaOrTableInLastArg =
    args.length >= 3 &&
    isRecord(lastArg) &&
    ("schema" in lastArg || "database" in lastArg || "db" in lastArg || "alias" in lastArg ||
      "table" in lastArg || "tableName" in lastArg || "table_name" in lastArg || "tbl" in lastArg);
  const hasColArgAfterFirstTwo = args.slice(2).some((a) => isColumnLikeCount(a) || hasSingleColumnOptionKey(a));
  const isLeadingSchema =
    cleanArg1 !== "" && cleanArg1 !== "*" && cleanArg1 !== "1" &&
    !isMainOrTempSchema(cleanArg1) && !isBoolLikeCount(arg1Str) &&
    !isWhereCountString(arg1Str) && !isUnsafeWhereCount(arg1Str) &&
    (isMainOrTempSchema(cleanArg0) ||
      (args.length >= 3 && !hasExplicitSchemaOrTableInLastArg &&
        cleanArg0 !== "" && cleanArg0 !== "*" && cleanArg0 !== "1" &&
        (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
          (!isStatsCount && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
        !isBoolLikeCount(arg0Str) && !isWhereCountString(arg0Str) &&
        !isUnsafeWhereCount(arg0Str) && hasColArgAfterFirstTwo));
  const isSwappedSchema =
    !isLeadingSchema && isMainOrTempSchema(cleanArg1) && cleanArg0 !== "" &&
    !isMainOrTempSchema(cleanArg0) &&
    (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0Str)) &&
    !isWhereCountString(arg0Str) && !isUnsafeWhereCount(arg0Str) &&
    (args.length === 2 || isColumnLikeCount(args[2]) || isBoolLikeCount(args[2]) || isWhereCondCount(args[2]));

  if (isLeadingSchema && isStatsCount) {
    if (!isMainOrTempSchema(cleanArg0) && !isRecord(args[2])) {
      markSpeculativeSchema(result);
    }
    args = [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  } else if (isSwappedSchema) {
    args = [combineSchemaTableIdent(cleanArg1, rawArg0Str), ...args.slice(2)];
  }
  return { args, useSchemaSlot: isLeadingSchema && !isStatsCount };
}

function assignCountTailArg(
  dynamicMapping: string[],
  args: unknown[],
  i: number,
  isStatsCount: boolean,
): void {
  const arg = args[i];
  const hasOtherCol =
    dynamicMapping.includes("column") || args.some((a, idx) => idx > i && isColumnLikeCount(a));
  const isOneWithoutColumn =
    (arg === 1 || arg === 1n ||
      (typeof arg === "string" && arg.trim().replace(/^["'`]+|["'`]+$/g, "").trim() === "1")) &&
    !hasOtherCol;

  if (isBoolLikeCount(arg) && !isOneWithoutColumn && !dynamicMapping.includes("distinct")) {
    dynamicMapping.push("distinct");
    return;
  }
  if ((isColumnLikeCount(arg) || isOneWithoutColumn) && !dynamicMapping.includes("column")) {
    if (isStatsCount) args[i] = unwrapSingleColCandidate(arg);
    dynamicMapping.push("column");
    return;
  }
  if ((isWhereCondCount(arg) || isUnsafeWhereCount(arg)) && !dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
    return;
  }
  if (isStatsCount) {
    if (!dynamicMapping.includes("column")) dynamicMapping.push("column");
    else if (!dynamicMapping.includes("distinct")) dynamicMapping.push("distinct");
    else if (!dynamicMapping.includes("conditions")) dynamicMapping.push("conditions");
    return;
  }
  if (dynamicMapping.includes("column") && !dynamicMapping.includes("distinct")) {
    dynamicMapping.push("distinct");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else if (!dynamicMapping.includes("column")) {
    dynamicMapping.push("column");
  } else if (!dynamicMapping.includes("distinct")) {
    dynamicMapping.push("distinct");
  }
}

export function normalizeStatsBasicAndCount(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  const { result } = state;

  if (
    methodName === "statsBasic" || scopedKey === "stats.statsBasic" ||
    methodName === "basic" || scopedKey === "stats.basic" ||
    methodName === "average" || scopedKey === "stats.average"
  ) {
    args = preprocessStatsBasicArgs(args, result);
    effectiveParamMapping = resolveStatsBasicMapping(args, effectiveParamMapping);
  }

  if (
    ((methodName === "count" || scopedKey === "core.count") && groupName !== "vector") ||
    methodName === "statsCount" || scopedKey === "stats.statsCount" || scopedKey === "stats.count"
  ) {
    const isStatsCount =
      methodName === "statsCount" || scopedKey === "stats.statsCount" ||
      scopedKey === "stats.count" || (groupName === "stats" && methodName === "count");
    if (args.length >= 2) {
      const processed = preprocessCountArgs(args, result, isStatsCount);
      args = processed.args;
      const dynamicMapping: string[] = processed.useSchemaSlot ? ["schema", "table"] : ["table"];
      for (let i = processed.useSchemaSlot ? 2 : 1; i < args.length; i++) {
        assignCountTailArg(dynamicMapping, args, i, isStatsCount);
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
