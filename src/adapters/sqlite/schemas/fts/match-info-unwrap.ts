/**
 * Cycle-Free Code Mode Container & Positional Tuple Unwrapping for `sqlite_fts_match_info`.
 *
 * No imports from `tools/` or `codemode/` — prevents static ESM circular dependencies.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
} from "../text/regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "../text/regex-direct-preprocess.js";
import {
  extractFtsContainerTuple,
  mapFtsPositionalMapping,
} from "./codemode-unwrap.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
} from "./direct-preprocess.js";
import { FTS_MATCH_INFO_CONSUMED_KEYS } from "./match-info-direct-preprocess.js";

export const FTS_MH_QUERY_KEYS = [
  "query",
  "search",
  "searchTerm",
  "search_term",
  "term",
  "q",
  "text",
  "match",
] as const;

const FTS_MATCH_INFO_OPTION_KEYS = new Set<string>(FTS_MATCH_INFO_CONSUMED_KEYS);

export const hasAnyFtsKey = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): boolean => keys.some((k) => k in obj);

export const cleanFtsSchemaToken = (s: string): string =>
  s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();

export const cleanFtsScalarToken = (s: string): string =>
  s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

export const isFtsBoolLikeStr = (unquoted: string): boolean =>
  /^(?:true|false|yes|no|on|off)$/i.test(unquoted);

export const isFtsIntLikeStr = (unquoted: string): boolean =>
  /^[+-]?\d+$/.test(unquoted);

export function tryParseFtsJsonArray(s: string): unknown[] | undefined {
  if (!s.startsWith("[") || !s.endsWith("]")) return undefined;
  try {
    const parsed: unknown = JSON.parse(s);
    return Array.isArray(parsed) ? (parsed as unknown[]) : undefined;
  } catch {
    return undefined;
  }
}

const isTypedNumericArrayArg = (arg: unknown): boolean =>
  arg !== null &&
  typeof arg === "object" &&
  (ArrayBuffer.isView(arg) ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      Object.prototype.toString.call(arg),
    ));

/** Shared Code Mode tuple/Set/Map container unwrapper for FTS match_info and headline. */
export function unwrapFtsPositionalContainer(
  rawVal: unknown,
  mapTuple: (args: unknown[]) => Record<string, unknown>,
): unknown {
  const { tupleArr, extraProps, directRecord } = extractFtsContainerTuple(rawVal);
  if (tupleArr === undefined) return directRecord;

  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;

  let args = tupleArr;
  if (
    args.length >= 2 &&
    (args[0] === undefined || args[0] === null) &&
    typeof args[1] === "string"
  ) {
    args = args.slice(1);
  }
  if (args.length === 0) return mergeExtra({});
  if (args.length === 1) {
    const single = args[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapFtsPositionalContainer(single, mapTuple));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ table: single });
  }

  const combined =
    extraProps !== undefined && !isRecord(args[args.length - 1])
      ? [...args, extraProps]
      : args;

  if (
    combined.length === 2 &&
    typeof combined[0] === "string" &&
    isRecord(combined[1]) &&
    hasAnyFtsKey(combined[1], FTS_TABLE_CANONICAL_AND_ALIASES) &&
    !hasAnyFtsKey(combined[1], FTS_SCHEMA_CANONICAL_AND_ALIASES)
  ) {
    return mergeExtra({
      ...copySafeOwnRegexProps(combined[1]),
      schema: combined[0],
    });
  }
  if (
    combined.length >= 2 &&
    isRecord(combined[0]) &&
    typeof combined[1] === "string"
  ) {
    if (
      combined.length === 2 &&
      hasAnyFtsKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES) &&
      !hasAnyFtsKey(combined[0], FTS_MH_QUERY_KEYS)
    ) {
      return mergeExtra({ ...copySafeOwnRegexProps(combined[0]), query: combined[1] });
    }
    if (
      combined.length === 2 &&
      hasAnyFtsKey(combined[0], FTS_MH_QUERY_KEYS) &&
      !hasAnyFtsKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES)
    ) {
      return mergeExtra({ ...copySafeOwnRegexProps(combined[0]), table: combined[1] });
    }
    if (
      combined.length === 3 &&
      typeof combined[2] === "string" &&
      !hasAnyFtsKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES)
    ) {
      return mergeExtra({
        ...copySafeOwnRegexProps(combined[0]),
        table: combined[1],
        query: combined[2],
      });
    }
  }

  return mergeExtra(mapTuple(combined));
}

function resolveMatchInfoLeadingMapping(args: unknown[]): {
  dynamicMapping: string[];
  startIndex: number;
} {
  const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
  const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
  const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
  const cleanFirst = cleanFtsSchemaToken(firstStr);
  const cleanSecond = cleanFtsSchemaToken(secondStr);
  const cleanThird = cleanFtsScalarToken(thirdStr);

  const isThirdWeightOrBoolOrNum =
    thirdStr.startsWith("[") ||
    (thirdStr.includes(",") && /^[+-]?\d/.test(thirdStr)) ||
    isFtsBoolLikeStr(cleanThird) ||
    isFtsIntLikeStr(cleanThird);
  const fourthArg = args[3];
  const isFirstSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst);
  const isSecondSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSecond);
  const isAttachedFourPlusArgs =
    args.length >= 4 &&
    (isFirstSimpleIdent || isSecondSimpleIdent) &&
    !isThirdWeightOrBoolOrNum &&
    (!(args.length === 4 && isRecord(fourthArg)) ||
      !hasAnyFtsKey(fourthArg, FTS_SCHEMA_CANONICAL_AND_ALIASES));
  const isSwappedKnownSchema =
    ["main", "temp"].includes(cleanSecond) &&
    !["main", "temp"].includes(cleanFirst);
  const fourthTrimmed = typeof fourthArg === "string" ? fourthArg.trim() : "";
  const unquotedFourth = cleanFtsScalarToken(fourthTrimmed);
  const isFourthFormatOrPlainStr =
    typeof fourthArg === "string" &&
    fourthTrimmed.length > 0 &&
    !fourthTrimmed.startsWith("[") &&
    !(fourthTrimmed.includes(",") && /^[+-]?\d/.test(fourthTrimmed)) &&
    !isFtsBoolLikeStr(unquotedFourth) &&
    !isFtsIntLikeStr(unquotedFourth);
  const hasLeadingSchema =
    (["main", "temp"].includes(cleanFirst) ||
      isSwappedKnownSchema ||
      isAttachedFourPlusArgs) &&
    secondStr.length > 0 &&
    thirdStr.length > 0 &&
    (["main", "temp"].includes(cleanFirst) ||
      isSwappedKnownSchema ||
      isFourthFormatOrPlainStr ||
      !/^(?:bm25|rank|summary|raw)$/i.test(cleanThird));

  return {
    dynamicMapping: hasLeadingSchema
      ? isSwappedKnownSchema || (!isFirstSimpleIdent && isSecondSimpleIdent)
        ? ["table", "schema", "query"]
        : ["schema", "table", "query"]
      : ["table", "query"],
    startIndex: hasLeadingSchema ? 3 : 2,
  };
}

function appendMatchInfoPositionalSlot(
  arg: unknown,
  dynamicMapping: string[],
  restKeys: readonly string[],
): void {
  const trimmedStr = typeof arg === "string" ? arg.trim() : "";
  const unquotedStr = cleanFtsScalarToken(trimmedStr);
  const isWeightLikeStr =
    typeof arg === "string" &&
    (trimmedStr.startsWith("[") ||
      (trimmedStr.includes(",") && /^[+-]?\d/.test(trimmedStr)));
  const collectionItems = Array.isArray(arg)
    ? arg
    : isSetInstance(arg)
      ? Array.from(arg)
      : typeof arg === "string"
        ? tryParseFtsJsonArray(trimmedStr)
        : undefined;
  const isStringColumnCollection =
    collectionItems !== undefined &&
    collectionItems.length > 0 &&
    collectionItems.every(
      (item) =>
        typeof item === "string" &&
        item.trim() !== "" &&
        Number.isNaN(Number(item.trim())),
    );

  if (isStringColumnCollection && !dynamicMapping.includes("columns")) {
    dynamicMapping.push("columns");
  } else if (
    (Array.isArray(arg) ||
      isTypedNumericArrayArg(arg) ||
      isSetInstance(arg) ||
      isWeightLikeStr) &&
    !dynamicMapping.includes("bm25Weights")
  ) {
    dynamicMapping.push("bm25Weights");
  } else if (
    (typeof arg === "boolean" ||
      (typeof arg === "string" && isFtsBoolLikeStr(unquotedStr))) &&
    !dynamicMapping.includes("includeRowData")
  ) {
    dynamicMapping.push("includeRowData");
  } else if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (typeof arg === "string" && isFtsIntLikeStr(unquotedStr))
  ) {
    if (!dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (!dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else if (
      (arg === 0 ||
        arg === 1 ||
        arg === 0n ||
        arg === 1n ||
        unquotedStr === "0" ||
        unquotedStr === "1") &&
      !dynamicMapping.includes("includeRowData")
    ) {
      dynamicMapping.push("includeRowData");
    } else {
      const fb = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fb !== undefined) dynamicMapping.push(fb);
    }
  } else if (typeof arg === "string" && !dynamicMapping.includes("format")) {
    dynamicMapping.push("format");
  } else {
    const fb = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fb !== undefined) dynamicMapping.push(fb);
  }
}

function mapPositionalFtsMatchInfo(args: unknown[]): Record<string, unknown> {
  if (args.length < 3) {
    return mapFtsPositionalMapping(
      args,
      ["table", "query", "format", "bm25Weights", "limit", "offset", "includeRowData"],
      FTS_MATCH_INFO_OPTION_KEYS,
    );
  }

  const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
  const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
  const cleanFirst = cleanFtsSchemaToken(firstStr);
  const cleanSecond = cleanFtsSchemaToken(secondStr);

  if (
    args.length === 3 &&
    firstStr.length > 0 &&
    secondStr.length > 0 &&
    isRecord(args[2]) &&
    hasAnyFtsKey(args[2], FTS_MH_QUERY_KEYS) &&
    !hasAnyFtsKey(args[2], FTS_SCHEMA_CANONICAL_AND_ALIASES)
  ) {
    const mapping =
      ["main", "temp"].includes(cleanSecond) &&
      !["main", "temp"].includes(cleanFirst)
        ? ["table", "schema"]
        : ["schema", "table"];
    return mapFtsPositionalMapping(args, mapping, FTS_MATCH_INFO_OPTION_KEYS);
  }

  const { dynamicMapping, startIndex } = resolveMatchInfoLeadingMapping(args);
  const restKeys = ["format", "bm25Weights", "limit", "offset", "includeRowData"];

  for (let i = startIndex; i < args.length; i++) {
    const arg = args[i];
    if (i === args.length - 1 && isRecord(arg)) break;
    appendMatchInfoPositionalSlot(arg, dynamicMapping, restKeys);
  }

  return mapFtsPositionalMapping(args, dynamicMapping, FTS_MATCH_INFO_OPTION_KEYS);
}

/** Unwrap Code Mode tuple/Set/Map containers for `sqlite_fts_match_info`. */
export function unwrapFtsMatchInfoCodeModeContainer(rawVal: unknown): unknown {
  return unwrapFtsPositionalContainer(rawVal, mapPositionalFtsMatchInfo);
}
