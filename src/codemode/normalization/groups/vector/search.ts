/**
 * db-mcp - Vector Search Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLikeValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import { hasVectorColOpt, isSqliteSchemaName, isVectorPayloadArg } from "./helpers.js";

function isSearchStrList(v: unknown): boolean {
  const arr = Array.isArray(v) ? v : isSetLikeValue(v) ? Array.from(v) : undefined;
  return arr !== undefined && arr.length > 0 && arr.every((x) => typeof x === "string");
}

function isWhereLikeString(s: string): boolean {
  const t = s.trim();
  return (
    (t.startsWith("[") && t.endsWith("]")) ||
    (t.startsWith("{") && t.endsWith("}")) ||
    /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(t)
  );
}

const unquoteTailStr = (s: string): string =>
  s.trim().replace(/^["'`]|["'`]$/g, "").trim();

function isPosIntArg(v: unknown): boolean {
  const isInt =
    typeof v === "bigint" ||
    (typeof v === "number" && Number.isInteger(v)) ||
    (typeof v === "string" && /^[+-]?\d+$/.test(unquoteTailStr(v)));
  if (!isInt) return false;
  const n = typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Number(unquoteTailStr(v));
  return n >= 1;
}

function assignSearchNumericTailArg(
  mapping: string[],
  arg: number | bigint | string,
  remainingTailArgs: unknown[],
  hasPositiveIntTailArg: boolean,
  tailLen: number,
): boolean {
  const numVal =
    typeof arg === "number" ? arg : typeof arg === "bigint" ? Number(arg) : Number(unquoteTailStr(arg));
  const isIntLiteral =
    typeof arg === "bigint" ||
    (typeof arg === "number" && Number.isInteger(arg)) ||
    (typeof arg === "string" && /^[+-]?\d+$/.test(unquoteTailStr(arg)));
  const shouldLeaveLimitForLaterInt =
    mapping.includes("minSimilarity") &&
    !mapping.includes("maxDistance") &&
    remainingTailArgs.some(isPosIntArg);
  if (
    isIntLiteral &&
    !shouldLeaveLimitForLaterInt &&
    (numVal >= 1 || (!hasPositiveIntTailArg && tailLen === 1)) &&
    !mapping.includes("limit")
  ) {
    mapping.push("limit");
    return true;
  }
  if (!mapping.includes("minSimilarity")) {
    mapping.push("minSimilarity");
    return true;
  }
  if (!mapping.includes("maxDistance")) {
    mapping.push("maxDistance");
    return true;
  }
  if (!Number.isNaN(numVal) && !mapping.includes("limit")) {
    mapping.push("limit");
    return true;
  }
  return false;
}

function assignSearchStringTailArg(mapping: string[], arg: string): boolean {
  const trimmed = arg.trim();
  const unquotedLower = unquoteTailStr(trimmed).toLowerCase();
  if (
    (unquotedLower === "true" || unquotedLower === "false" ||
      unquotedLower === "yes" || unquotedLower === "no" ||
      unquotedLower === "on" || unquotedLower === "off") &&
    !mapping.includes("includeVector")
  ) {
    mapping.push("includeVector");
    return true;
  }
  if (isWhereLikeString(trimmed)) {
    if (!mapping.includes("conditions")) {
      mapping.push("conditions");
      return true;
    }
    if (!mapping.includes("whereClause")) {
      mapping.push("whereClause");
      return true;
    }
  }
  if ((trimmed.includes(",") || trimmed === "*" || trimmed.endsWith(".*")) && !mapping.includes("returnColumns")) {
    mapping.push("returnColumns");
    return true;
  }
  if (!mapping.includes("metric")) {
    mapping.push("metric");
    return true;
  }
  if (!mapping.includes("conditions")) {
    mapping.push("conditions");
    return true;
  }
  return false;
}

function assignSearchTailArg(
  mapping: string[],
  tailArgs: unknown[],
  idx: number,
  hasPositiveIntTailArg: boolean,
  defaultOrder: readonly string[],
): void {
  const arg = tailArgs[idx];
  if (typeof arg === "boolean" && !mapping.includes("includeVector")) {
    mapping.push("includeVector");
    return;
  }
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (typeof arg === "string" &&
      unquoteTailStr(arg) !== "" &&
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(unquoteTailStr(arg)))
  ) {
    if (assignSearchNumericTailArg(mapping, arg, tailArgs.slice(idx + 1), hasPositiveIntTailArg, tailArgs.length)) {
      return;
    }
  } else if (isSearchStrList(arg)) {
    if (!mapping.includes("returnColumns")) {
      mapping.push("returnColumns");
      return;
    }
  } else if (Array.isArray(arg) || isSetLikeValue(arg)) {
    if (!mapping.includes("conditions")) {
      mapping.push("conditions");
      return;
    }
  } else if (typeof arg === "string") {
    if (assignSearchStringTailArg(mapping, arg)) return;
  } else if (isRecord(arg)) {
    if (!mapping.includes("conditions")) {
      mapping.push("conditions");
      return;
    }
  }
  const fallback = defaultOrder.find((k) => !mapping.includes(k));
  if (fallback !== undefined) mapping.push(fallback);
}

function buildSearchTailMapping(prefix: string[], tailArgs: unknown[]): string[] {
  const mapping = [...prefix];
  const defaultOrder = [
    "conditions", "whereClause", "minSimilarity", "maxDistance",
    "returnColumns", "includeVector", "limit", "metric",
  ];
  const hasPositiveIntTailArg = tailArgs.some(isPosIntArg);
  for (let idx = 0; idx < tailArgs.length; idx++) {
    assignSearchTailArg(mapping, tailArgs, idx, hasPositiveIntTailArg, defaultOrder);
  }
  for (const k of defaultOrder) {
    if (!mapping.includes(k)) mapping.push(k);
  }
  return mapping;
}

function resolveVectorSearchMapping(args: unknown[]): string[] | undefined {
  const hasTrailingVecColOpt = args.slice(3).some((a) => isRecord(a) && hasVectorColOpt(a));
  const hasLeadingSchema =
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isVectorPayloadArg(args[1]) &&
    !isSqliteSchemaName(args[1]) &&
    ((args.length >= 3 && isSqliteSchemaName(args[0])) ||
      (args.length >= 4 && isVectorPayloadArg(args[2]) && hasTrailingVecColOpt) ||
      (args.length >= 4 && typeof args[2] === "string" && !isVectorPayloadArg(args[2]) && isVectorPayloadArg(args[3])));
  const hasSwappedSchema =
    !hasLeadingSchema &&
    args.length >= 3 &&
    typeof args[0] === "string" &&
    !isSqliteSchemaName(args[0]) &&
    !isVectorPayloadArg(args[0]) &&
    isSqliteSchemaName(args[1]);
  const searchArgs = hasLeadingSchema
    ? args.slice(1)
    : hasSwappedSchema
      ? [args[0], ...args.slice(2)]
      : args;

  let mapped: string[] | undefined;
  if (searchArgs.length >= 2 && isVectorPayloadArg(searchArgs[1])) {
    mapped = buildSearchTailMapping(["table", "queryVector"], searchArgs.slice(2));
  } else if (searchArgs.length >= 3 && typeof searchArgs[1] === "string") {
    mapped = buildSearchTailMapping(["table", "vectorColumn", "queryVector"], searchArgs.slice(3));
  } else if (searchArgs.length === 2 && typeof searchArgs[0] === "string" && isRecord(searchArgs[1])) {
    mapped = ["table"];
  }
  if (mapped === undefined || mapped.length === 0) return mapped;
  if (hasLeadingSchema) return ["schema", ...mapped];
  if (hasSwappedSchema) return [mapped[0] ?? "table", "schema", ...mapped.slice(1)];
  return mapped;
}

export function normalizeVectorSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    (groupName === "vector" && (methodName === "search" || methodName === "find" || methodName === "query")) ||
    scopedKey === "vector.search" || scopedKey === "vector.find" || scopedKey === "vector.query" ||
    methodName === "vectorSearch" || scopedKey === "vector.vectorSearch"
  ) {
    const mapped = resolveVectorSearchMapping(args);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
