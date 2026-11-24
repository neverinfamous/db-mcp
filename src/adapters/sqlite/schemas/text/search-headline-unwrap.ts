/**
 * Cycle-Free Code Mode Container & Positional Tuple Unwrapping for `sqlite_fts_headline`.
 *
 * No imports from `tools/` or `codemode/` — prevents static ESM circular dependencies.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { mapFtsPositionalMapping } from "../fts/codemode-unwrap.js";
import { FTS_SCHEMA_CANONICAL_AND_ALIASES } from "../fts/direct-preprocess.js";
import {
  cleanFtsScalarToken,
  cleanFtsSchemaToken,
  FTS_MH_QUERY_KEYS,
  hasAnyFtsKey,
  isFtsBoolLikeStr,
  isFtsIntLikeStr,
  tryParseFtsJsonArray,
  unwrapFtsPositionalContainer,
} from "../fts/match-info-unwrap.js";
import { isSetInstance } from "./regex-codemode-helpers.js";
import { FTS_HEADLINE_CONSUMED_KEYS } from "./search-headline-direct-preprocess.js";

const FTS_STOP_SEL_KEYS = [
  "stopSel",
  "stop_sel",
  "stopMarker",
  "endSel",
  "closeTag",
  "stopTag",
] as const;

const FTS_COL_KEYS = [
  "column",
  "columns",
  "col",
  "cols",
  "field",
  "fields",
  "columnName",
  "column_name",
  "columnNames",
  "column_names",
] as const;

const FTS_HEADLINE_OPTION_KEYS = new Set<string>(FTS_HEADLINE_CONSUMED_KEYS);

function isHeadlineMarkerToken(
  s: string,
  nextS?: string,
  afterNextS?: string,
): boolean {
  if (s === "*") {
    return nextS === "*" && afterNextS !== "*";
  }
  if (/^<[^>]+>$|^[*_~`>|<={}[\]()]+$/.test(s)) {
    return true;
  }
  return (
    /^\[[^\]]+\]$/.test(s) &&
    nextS !== undefined &&
    /^\[\/?[^\]]*\]$/.test(nextS)
  );
}

function isHeadlineFourthColumnsOrOptions(
  args: readonly unknown[],
  thirdStr: string,
  fourthArg: unknown,
  fourthStr: string,
  fifthArg: unknown,
  sixthArg: unknown,
): boolean {
  const fifthStr = typeof fifthArg === "string" ? fifthArg.trim() : "";
  const sixthStr = typeof sixthArg === "string" ? sixthArg.trim() : "";
  const isFourthColumnsArg =
    args.length >= 4 &&
    (Array.isArray(fourthArg) ||
      isSetInstance(fourthArg) ||
      (typeof fourthArg === "string" &&
        tryParseFtsJsonArray(fourthStr) !== undefined &&
        !isHeadlineMarkerToken(
          thirdStr,
          fourthStr,
          typeof fifthArg === "string" ? fifthStr : undefined,
        ) &&
        !isHeadlineMarkerToken(
          fourthStr,
          typeof fifthArg === "string" ? fifthStr : undefined,
          typeof sixthArg === "string" ? sixthStr : undefined,
        )));
  const isFourthOptionsWithCol =
    args.length === 4 &&
    !isHeadlineMarkerToken(thirdStr) &&
    isRecord(fourthArg) &&
    !hasAnyFtsKey(fourthArg, FTS_SCHEMA_CANONICAL_AND_ALIASES) &&
    !hasAnyFtsKey(fourthArg, FTS_STOP_SEL_KEYS) &&
    hasAnyFtsKey(fourthArg, FTS_COL_KEYS);
  return isFourthColumnsArg || isFourthOptionsWithCol;
}

function hasHeadlineTrailingSchemaMarkers(
  args: readonly unknown[],
  thirdStr: string,
  fourthArg: unknown,
  fourthStr: string,
  fifthArg: unknown,
  sixthArg: unknown,
): boolean {
  const fifthStr = typeof fifthArg === "string" ? fifthArg.trim() : "";
  const sixthStr = typeof sixthArg === "string" ? sixthArg.trim() : "";
  const cleanSixth = cleanFtsScalarToken(sixthStr);
  const hasFourTrailingStrings =
    args.length >= 6 &&
    typeof fourthArg === "string" &&
    typeof fifthArg === "string" &&
    typeof sixthArg === "string" &&
    !isHeadlineMarkerToken(fourthStr, fifthStr) &&
    !isFtsBoolLikeStr(cleanSixth) &&
    !isFtsIntLikeStr(cleanSixth);
  const hasShiftedMarkers =
    args.length >= 5 &&
    typeof fourthArg === "string" &&
    typeof fifthArg === "string" &&
    !isHeadlineMarkerToken(thirdStr, fourthStr, fifthStr) &&
    !isHeadlineMarkerToken(
      fourthStr,
      fifthStr,
      typeof sixthArg === "string" ? sixthStr : undefined,
    ) &&
    isHeadlineMarkerToken(
      fifthStr,
      typeof sixthArg === "string" ? sixthStr : undefined,
    );
  return hasFourTrailingStrings || hasShiftedMarkers;
}

function resolveHeadlineLeadingSchemaFlags(
  args: readonly unknown[],
  cleanFirst: string,
  cleanSecond: string,
): {
  hasLeadingSchema: boolean;
  isFirstSimpleIdent: boolean;
  isSecondSimpleIdent: boolean;
  isSwappedKnownSchema: boolean;
} {
  const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
  const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
  const fourthArg = args[3];
  const fourthStr = typeof fourthArg === "string" ? fourthArg.trim() : "";
  const fifthArg = args[4];
  const sixthArg = args[5];
  const isFirstSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanFirst);
  const isSecondSimpleIdent = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSecond);
  const isSwappedKnownSchema =
    ["main", "temp"].includes(cleanSecond) &&
    !["main", "temp"].includes(cleanFirst);
  const hasTrailingCue =
    isHeadlineFourthColumnsOrOptions(
      args,
      thirdStr,
      fourthArg,
      fourthStr,
      fifthArg,
      sixthArg,
    ) ||
    hasHeadlineTrailingSchemaMarkers(
      args,
      thirdStr,
      fourthArg,
      fourthStr,
      fifthArg,
      sixthArg,
    );
  const hasLeadingSchema =
    (["main", "temp"].includes(cleanFirst) ||
      isSwappedKnownSchema ||
      ((isFirstSimpleIdent || isSecondSimpleIdent) && hasTrailingCue)) &&
    secondStr.length > 0 &&
    thirdStr.length > 0;
  return {
    hasLeadingSchema,
    isFirstSimpleIdent,
    isSecondSimpleIdent,
    isSwappedKnownSchema,
  };
}

function resolveHeadlineNumericSlot(
  arg: unknown,
  unquotedStr: string,
  dynamicMapping: string[],
  restKeys: readonly string[],
): void {
  if (
    dynamicMapping.includes("stopSel") &&
    !dynamicMapping.includes("snippetWords")
  ) {
    dynamicMapping.push("snippetWords");
  } else if (!dynamicMapping.includes("limit")) {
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
  } else if (!dynamicMapping.includes("snippetWords")) {
    dynamicMapping.push("snippetWords");
  } else {
    const fb = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fb !== undefined) dynamicMapping.push(fb);
  }
}

function appendHeadlinePositionalSlot(
  args: readonly unknown[],
  i: number,
  dynamicMapping: string[],
  restKeys: readonly string[],
): void {
  const arg = args[i];
  const trimmedStr = typeof arg === "string" ? arg.trim() : "";
  const unquotedStr = cleanFtsScalarToken(trimmedStr);
  const isSetOrArrayArg = Array.isArray(arg) || isSetInstance(arg);

  if (
    (typeof arg === "boolean" ||
      (typeof arg === "string" && isFtsBoolLikeStr(unquotedStr))) &&
    !dynamicMapping.includes("includeRowData")
  ) {
    dynamicMapping.push("includeRowData");
  } else if (
    isSetOrArrayArg &&
    !dynamicMapping.includes("column") &&
    !dynamicMapping.includes("columns")
  ) {
    dynamicMapping.push("columns");
  } else if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (typeof arg === "string" && isFtsIntLikeStr(unquotedStr))
  ) {
    resolveHeadlineNumericSlot(arg, unquotedStr, dynamicMapping, restKeys);
  } else if (typeof arg === "string") {
    const nextArg = args[i + 1];
    const afterNextArg = args[i + 2];
    const isMarkerLike = isHeadlineMarkerToken(
      trimmedStr,
      typeof nextArg === "string" ? nextArg.trim() : undefined,
      typeof afterNextArg === "string" ? afterNextArg.trim() : undefined,
    );
    if (
      !dynamicMapping.includes("column") &&
      !dynamicMapping.includes("columns") &&
      !dynamicMapping.includes("startSel") &&
      !isMarkerLike
    ) {
      dynamicMapping.push("column");
    } else if (!dynamicMapping.includes("startSel")) {
      dynamicMapping.push("startSel");
    } else if (!dynamicMapping.includes("stopSel")) {
      dynamicMapping.push("stopSel");
    } else {
      const fb = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fb !== undefined) dynamicMapping.push(fb);
    }
  } else {
    const fb = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fb !== undefined) dynamicMapping.push(fb);
  }
}

function mapPositionalFtsHeadline(args: unknown[]): Record<string, unknown> {
  if (args.length < 3) {
    return mapFtsPositionalMapping(
      args,
      ["table", "query", "column", "startSel", "stopSel", "snippetWords", "limit", "offset", "includeRowData"],
      FTS_HEADLINE_OPTION_KEYS,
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
    return mapFtsPositionalMapping(args, mapping, FTS_HEADLINE_OPTION_KEYS);
  }

  const {
    hasLeadingSchema,
    isFirstSimpleIdent,
    isSecondSimpleIdent,
    isSwappedKnownSchema,
  } = resolveHeadlineLeadingSchemaFlags(args, cleanFirst, cleanSecond);

  const dynamicMapping: string[] = hasLeadingSchema
    ? isSwappedKnownSchema || (!isFirstSimpleIdent && isSecondSimpleIdent)
      ? ["table", "schema", "query"]
      : ["schema", "table", "query"]
    : ["table", "query"];
  const startIndex = hasLeadingSchema ? 3 : 2;
  const restKeys = [
    "column",
    "startSel",
    "stopSel",
    "snippetWords",
    "limit",
    "offset",
    "includeRowData",
  ];

  for (let i = startIndex; i < args.length; i++) {
    if (i === args.length - 1 && isRecord(args[i])) break;
    appendHeadlinePositionalSlot(args, i, dynamicMapping, restKeys);
  }

  return mapFtsPositionalMapping(args, dynamicMapping, FTS_HEADLINE_OPTION_KEYS);
}

/** Unwrap Code Mode tuple/Set/Map containers for `sqlite_fts_headline`. */
export function unwrapFtsHeadlineCodeModeContainer(rawVal: unknown): unknown {
  return unwrapFtsPositionalContainer(rawVal, mapPositionalFtsHeadline);
}
