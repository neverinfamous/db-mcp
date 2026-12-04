/**
 * Cycle-Free Code Mode Container & Positional Tuple Unwrapping for FTS Search/Rebuild
 *
 * No imports from `tools/` or `codemode/` — prevents static ESM circular dependencies.
 * Mirrors Code Mode `ftsRebuild` and `ftsSearch` tuple/Map/Set/trailing-options rules.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
} from "../text/regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "../text/regex-direct-preprocess.js";
import { isTrailingOptionsObject } from "../text/replace-trim-codemode-helpers.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_SEARCH_CONSUMED_KEYS,
  FTS_TABLE_CANONICAL_AND_ALIASES,
} from "./direct-preprocess.js";

const FTS_QUERY_KEYS = [
  "query",
  "search",
  "searchTerm",
  "search_term",
  "term",
  "q",
  "text",
  "match",
] as const;

const FTS_COL_KEYS = [
  "columns",
  "cols",
  "column",
  "col",
  "field",
  "fields",
  "columnNames",
  "column_names",
] as const;

const FTS_REBUILD_OPTION_KEYS = new Set<string>([
  ...FTS_TABLE_CANONICAL_AND_ALIASES,
  ...FTS_SCHEMA_CANONICAL_AND_ALIASES,
]);

const FTS_SEARCH_OPTION_KEYS = new Set<string>(FTS_SEARCH_CONSUMED_KEYS);

const hasAnyKey = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): boolean => keys.some((k) => k in obj);

const cleanSchemaToken = (s: string): string =>
  s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();

export function extractFtsContainerTuple(params: unknown): {
  tupleArr: unknown[] | undefined;
  extraProps: Record<string, unknown> | undefined;
  directRecord: unknown;
} {
  if (isMapInstance(params)) {
    return {
      tupleArr: undefined,
      extraProps: undefined,
      directRecord: mapToCleanRecord(params),
    };
  }
  if (Array.isArray(params)) {
    return { tupleArr: params, extraProps: undefined, directRecord: params };
  }
  if (isSetInstance(params)) {
    return {
      tupleArr: Array.from(params),
      extraProps: undefined,
      directRecord: params,
    };
  }
  if (isPlainZeroArgObject(params) && isRecord(params)) {
    const tblKey = [
      "table",
      "tableName",
      "table_name",
      "ftsTable",
      "fts_table",
      "tbl",
    ].find((k) => k in params);
    if (tblKey !== undefined) {
      const tblVal = params[tblKey];
      const rest = Object.fromEntries(
        Object.entries(params).filter(([k]) => k !== tblKey),
      );
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal)
        ? tblVal
        : isSetInstance(tblVal)
          ? Array.from(tblVal)
          : undefined;
      if (arr !== undefined && (arr.length > 1 || !hasRest)) {
        return {
          tupleArr: arr,
          extraProps: hasRest ? rest : undefined,
          directRecord: params,
        };
      }
      if (isMapInstance(tblVal)) {
        const mapObj = mapToCleanRecord(tblVal);
        return {
          tupleArr: undefined,
          extraProps: undefined,
          directRecord: hasRest ? { ...mapObj, ...rest } : mapObj,
        };
      }
    }
  }
  return { tupleArr: undefined, extraProps: undefined, directRecord: params };
}

export function mapFtsPositionalMapping(
  args: unknown[],
  mapping: readonly string[],
  optionKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, optionKeys);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};
  for (let i = 0; i < posArgs.length && i < mapping.length; i++) {
    const key = mapping[i];
    if (key !== undefined && posArgs[i] !== undefined && out[key] === undefined) {
      out[key] = posArgs[i];
    }
  }
  return out;
}

function appendSearchPositionalSlot(
  arg: unknown,
  isStartIndex: boolean,
  dynamicMapping: string[],
  boolKeys: readonly string[],
  restKeys: readonly string[],
): void {
  const trimmedStr = typeof arg === "string" ? arg.trim() : "";
  const unquotedStr = trimmedStr.replace(/^["'`]+|["'`]+$/g, "").trim();
  const isBoolStr =
    typeof arg === "string" &&
    /^(?:true|false|yes|no|on|off)$/i.test(unquotedStr);
  const isNumericStr =
    typeof arg === "string" && /^[+-]?\d+$/.test(unquotedStr);
  const isSetOrArrayArg = Array.isArray(arg) || isSetInstance(arg);

  if (isSetOrArrayArg && !dynamicMapping.includes("columns")) {
    dynamicMapping.push("columns");
  } else if (typeof arg === "number" || typeof arg === "bigint" || isNumericStr) {
    if (!dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (!dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else if (
      arg === 0 ||
      arg === 1 ||
      arg === 0n ||
      arg === 1n ||
      unquotedStr === "0" ||
      unquotedStr === "1"
    ) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      if (nextBool !== undefined) dynamicMapping.push(nextBool);
    } else {
      const fb = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fb !== undefined) dynamicMapping.push(fb);
    }
  } else if (typeof arg === "boolean" || isBoolStr) {
    const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
    if (nextBool !== undefined) dynamicMapping.push(nextBool);
  } else if (typeof arg === "string") {
    if (
      isStartIndex &&
      !dynamicMapping.includes("columns") &&
      !/^eyJ[A-Za-z0-9+/=_-]+$/.test(trimmedStr)
    ) {
      dynamicMapping.push("columns");
    } else if (!dynamicMapping.includes("cursor")) {
      dynamicMapping.push("cursor");
    } else if (!dynamicMapping.includes("columns")) {
      dynamicMapping.push("columns");
    }
  } else {
    const fb = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fb !== undefined) dynamicMapping.push(fb);
  }
}

function resolveSearchLeadingMapping(args: unknown[]): {
  dynamicMapping: string[];
  startIndex: number;
} {
  const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
  const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
  const thirdStr = typeof args[2] === "string" ? args[2].trim() : "";
  const cleanFirst = cleanSchemaToken(firstStr);
  const cleanSecond = cleanSchemaToken(secondStr);

  const fourthArg = args[3];
  const fourthStr = typeof fourthArg === "string" ? fourthArg.trim() : "";
  const unquotedFourth = fourthStr.replace(/^["'`]+|["'`]+$/g, "").trim();
  const isFourthColumnsArg =
    args.length >= 4 &&
    (Array.isArray(fourthArg) ||
      isSetInstance(fourthArg) ||
      (typeof fourthArg === "string" &&
        fourthStr.length > 0 &&
        !/^(?:true|false|yes|no|on|off)$/i.test(unquotedFourth) &&
        !/^[+-]?\d+$/.test(unquotedFourth) &&
        !/^eyJ[A-Za-z0-9+/=_-]+$/.test(fourthStr)));
  const isFourthOptionsWithCol =
    args.length === 4 &&
    isRecord(fourthArg) &&
    !hasAnyKey(fourthArg, FTS_SCHEMA_CANONICAL_AND_ALIASES) &&
    hasAnyKey(fourthArg, FTS_COL_KEYS);
  const isSwappedKnownSchema =
    ["main", "temp"].includes(cleanSecond) &&
    !["main", "temp"].includes(cleanFirst);
  const hasLeadingSchema =
    (["main", "temp"].includes(cleanFirst) ||
      isSwappedKnownSchema ||
      isFourthColumnsArg ||
      isFourthOptionsWithCol) &&
    firstStr.length > 0 &&
    secondStr.length > 0 &&
    thirdStr.length > 0;

  return {
    dynamicMapping: hasLeadingSchema
      ? isSwappedKnownSchema
        ? ["table", "schema", "query"]
        : ["schema", "table", "query"]
      : ["table", "query"],
    startIndex: hasLeadingSchema ? 3 : 2,
  };
}

function mapPositionalFtsSearch(args: unknown[]): Record<string, unknown> {
  if (args.length < 3) {
    return mapFtsPositionalMapping(
      args,
      ["table", "query", "columns", "limit", "highlight", "includeFacets", "includeRowData", "cursor"],
      FTS_SEARCH_OPTION_KEYS,
    );
  }
  const firstStr = typeof args[0] === "string" ? args[0].trim() : "";
  const secondStr = typeof args[1] === "string" ? args[1].trim() : "";
  const cleanFirst = cleanSchemaToken(firstStr);
  const cleanSecond = cleanSchemaToken(secondStr);

  if (
    args.length === 3 &&
    firstStr.length > 0 &&
    secondStr.length > 0 &&
    isRecord(args[2]) &&
    hasAnyKey(args[2], FTS_QUERY_KEYS) &&
    !hasAnyKey(args[2], FTS_SCHEMA_CANONICAL_AND_ALIASES)
  ) {
    const mapping =
      ["main", "temp"].includes(cleanSecond) &&
      !["main", "temp"].includes(cleanFirst)
        ? ["table", "schema"]
        : ["schema", "table"];
    return mapFtsPositionalMapping(args, mapping, FTS_SEARCH_OPTION_KEYS);
  }

  const { dynamicMapping, startIndex } = resolveSearchLeadingMapping(args);
  const boolKeys = ["highlight", "includeFacets", "includeRowData"];
  const restKeys = [
    "columns",
    "limit",
    "offset",
    "highlight",
    "includeFacets",
    "includeRowData",
    "cursor",
  ];

  for (let i = startIndex; i < args.length; i++) {
    const arg = args[i];
    if (i === args.length - 1 && isRecord(arg)) break;
    appendSearchPositionalSlot(
      arg,
      i === startIndex,
      dynamicMapping,
      boolKeys,
      restKeys,
    );
  }

  return mapFtsPositionalMapping(args, dynamicMapping, FTS_SEARCH_OPTION_KEYS);
}

function unwrapTwoOrThreeArgFtsContainer(
  combined: unknown[],
  isRebuild: boolean,
): Record<string, unknown> | undefined {
  if (
    combined.length === 2 &&
    typeof combined[0] === "string" &&
    isRecord(combined[1]) &&
    hasAnyKey(combined[1], FTS_TABLE_CANONICAL_AND_ALIASES) &&
    !hasAnyKey(combined[1], FTS_SCHEMA_CANONICAL_AND_ALIASES)
  ) {
    return {
      ...copySafeOwnRegexProps(combined[1]),
      schema: combined[0],
    };
  }
  if (
    isRebuild &&
    combined.length === 2 &&
    isRecord(combined[0]) &&
    typeof combined[1] === "string"
  ) {
    const hasTable = hasAnyKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES);
    const key =
      hasTable && !hasAnyKey(combined[0], FTS_SCHEMA_CANONICAL_AND_ALIASES)
        ? "schema"
        : "table";
    return { ...copySafeOwnRegexProps(combined[0]), [key]: combined[1] };
  }
  if (
    !isRebuild &&
    combined.length >= 2 &&
    isRecord(combined[0]) &&
    typeof combined[1] === "string"
  ) {
    if (
      combined.length === 2 &&
      hasAnyKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES) &&
      !hasAnyKey(combined[0], FTS_QUERY_KEYS)
    ) {
      return { ...copySafeOwnRegexProps(combined[0]), query: combined[1] };
    }
    if (
      combined.length === 2 &&
      hasAnyKey(combined[0], FTS_QUERY_KEYS) &&
      !hasAnyKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES)
    ) {
      return { ...copySafeOwnRegexProps(combined[0]), table: combined[1] };
    }
    if (
      combined.length === 3 &&
      typeof combined[2] === "string" &&
      !hasAnyKey(combined[0], FTS_TABLE_CANONICAL_AND_ALIASES)
    ) {
      return {
        ...copySafeOwnRegexProps(combined[0]),
        table: combined[1],
        query: combined[2],
      };
    }
  }
  return undefined;
}

function unwrapFtsContainer(
  rawVal: unknown,
  isRebuild: boolean,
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
      return mergeExtra(unwrapFtsContainer(single, isRebuild));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ table: single });
  }

  const combined =
    extraProps !== undefined && !isRecord(args[args.length - 1])
      ? [...args, extraProps]
      : args;

  const special = unwrapTwoOrThreeArgFtsContainer(combined, isRebuild);
  if (special !== undefined) {
    return mergeExtra(special);
  }

  return mergeExtra(
    isRebuild
      ? mapFtsPositionalMapping(
          combined,
          ["table", "schema"],
          FTS_REBUILD_OPTION_KEYS,
        )
      : mapPositionalFtsSearch(combined),
  );
}

/** Unwrap Code Mode tuple/Set/Map containers for `sqlite_fts_rebuild`. */
export function unwrapFtsRebuildCodeModeContainer(rawVal: unknown): unknown {
  return unwrapFtsContainer(rawVal, true);
}

/** Unwrap Code Mode tuple/Set/Map containers for `sqlite_fts_search`. */
export function unwrapFtsSearchCodeModeContainer(rawVal: unknown): unknown {
  return unwrapFtsContainer(rawVal, false);
}
