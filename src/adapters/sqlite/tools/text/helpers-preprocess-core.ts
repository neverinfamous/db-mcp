/**
 * Text Tool Preprocessing Core
 *
 * Valid enum constants, parameter alias maps, and shared parameter normalization
 * for SQLite text tools.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";
import {
  isOneOf,
  isSetInstance,
  isMapInstance,
  mapToRecord,
  splitUnquotedByChar,
  unwrapSingleStringEntry,
  normalizeRegexInputs,
  inferTableAndColumnFromDottedRefs,
  applyExplicitSchemaToTable,
  normalizeConditionsAndWhereClause,
  resolveQualifiedTableColumnSplit,
} from "./helpers-preprocess-conditions.js";

export { isOneOf, isSetInstance, resolveQualifiedTableColumnSplit };

/**
 * Valid enum values for handler-side validation.
 * These are validated inside the handler's try/catch to produce structured
 * errors instead of raw MCP -32602 frames from Zod enum rejection.
 */
export const VALID_TEXT_CASE_MODES = ["upper", "lower"] as const;
export const VALID_NORMALIZE_MODES = ["nfc", "nfd", "nfkc", "nfkd", "strip_accents", "accents"] as const;
export const VALID_VALIDATE_PATTERNS = ["email", "phone", "url", "uuid", "ipv4", "custom"] as const;
export const VALID_PHONETIC_ALGORITHMS = ["soundex", "metaphone"] as const;
export const VALID_TRIM_MODES = ["both", "left", "right"] as const;
export const VALID_SEARCH_TECHNIQUES = ["exact", "fuzzy", "phonetic"] as const;
export const VALID_HYBRID_METRICS = ["cosine", "euclidean", "dot"] as const;

export const REGEX_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  regex: "pattern", regexp: "pattern", expr: "pattern", expression: "pattern",
  regexFlags: "flags",
  group: "groupIndex", captureGroup: "groupIndex", index: "groupIndex",
  invert: "invertMatch", negate: "invertMatch", not: "invertMatch",
  includeRow: "includeRowData", returnRowData: "includeRowData", fullRow: "includeRowData",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const SPLIT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  delim: "delimiter", sep: "delimiter", separator: "delimiter", splitBy: "delimiter",
  maxParts: "maxSplits", trimParts: "trim",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const CONCAT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnNames: "columns", cols: "columns", fields: "columns",
  column: "columns", columnName: "columns", col: "columns", field: "columns",
  sep: "separator", delim: "separator", delimiter: "separator",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const REPLACE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  searchPattern: "search", find: "search", from: "search", oldText: "search",
  replaceWith: "replacement", replace: "replacement", with: "replacement", newText: "replacement", to: "replacement", value: "replacement",
  version: "expectedVersion",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const TRIM_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  side: "mode", direction: "mode", trimMode: "mode", type: "mode",
  chars: "characters", char: "characters", trimChars: "characters",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const CASE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  caseMode: "mode", case: "mode", type: "mode", operation: "mode", action: "mode", format: "mode", to: "mode", direction: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const SUBSTRING_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  startIndex: "start", startPos: "start", position: "start", pos: "start", from: "start", index: "start",
  len: "length", count: "length", size: "length", numChars: "length",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const FUZZY_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  distance: "maxDistance", maxDist: "maxDistance", editDistance: "maxDistance", threshold: "maxDistance",
  tokenized: "tokenize", splitWords: "tokenize",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const PHONETIC_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  query: "search", searchTerm: "search", term: "search", pattern: "search", text: "search", value: "search",
  algo: "algorithm", method: "algorithm", phoneticAlgorithm: "algorithm", type: "algorithm", mode: "algorithm",
  includeRow: "includeRowData", returnRowData: "includeRowData", fullRow: "includeRowData",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const NORMALIZE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  form: "mode", normalization: "mode", type: "mode", operation: "mode", action: "mode", format: "mode",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const VALIDATE_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  type: "pattern", validationType: "pattern", format: "pattern", mode: "pattern", rule: "pattern", validator: "pattern",
  regex: "customPattern", regexp: "customPattern", customRegex: "customPattern", expr: "customPattern", expression: "customPattern",
  flags: "customFlags", regexFlags: "customFlags",
  maxInvalidRows: "maxInvalid", maxErrors: "maxInvalid",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};
export const SENTIMENT_PARAM_ALIASES: Record<string, string> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  words: "returnWords", includeWords: "returnWords", matchedWords: "returnWords",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};

const EMPTY_STRING_FALLBACK_CANONICALS = new Set([
  "table", "column", "columns", "search", "pattern", "mode", "algorithm",
  "customPattern", "schema", "maxDistance", "maxSplits", "tokenize",
  "includeRowData", "limit", "offset", "customFlags", "maxInvalid",
]);

export function splitUnquotedDots(ref: string): string[] {
  return splitUnquotedByChar(ref, ".");
}

export function splitUnquotedCommas(input: string): string[] {
  return splitUnquotedByChar(input, ",");
}

export function unwrapTextTupleOrMapParams(
  params: unknown,
  methodName: string,
): unknown {
  if (isMapInstance(params)) return mapToRecord(params);
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params)) {
    const tblKey = [
      "table",
      "tableName",
      "table_name",
      "ftsTable",
      "fts_table",
      "tbl",
      ...(methodName === "sentiment" ? ["text"] : []),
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
      if (arr !== undefined && (arr.length > 1 || (!hasRest && tblKey !== "text"))) {
        tupleArr = arr;
        if (hasRest) extraProps = rest;
      } else if (isMapInstance(tblVal)) {
        const mapObj = mapToRecord(tblVal);
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }
  if (tupleArr === undefined) return params;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapTextTupleOrMapParams(single, methodName));
    }
    if (isRecord(single)) return mergeExtra(single);
    return mergeExtra(
      methodName === "sentiment"
        ? { text: single }
        : methodName === "ftsCreate"
          ? { tableName: single }
          : { table: single },
    );
  }
  return mergeExtra(
    normalizeParams(
      methodName,
      extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
        ? [...tupleArr, extraProps]
        : tupleArr,
      "text",
    ),
  );
}

function applyAliasMapping(
  normalized: Record<string, unknown>,
  aliasMap: Record<string, string>,
): void {
  const effectiveAliases: Record<string, string> = {
    database: "schema",
    db: "schema",
    alias: "schema",
    ...(aliasMap !== CONCAT_PARAM_ALIASES
      ? {
          columns: "column",
          columnNames: "column",
          cols: "column",
          fields: "column",
        }
      : {}),
    ...aliasMap,
  };
  for (const [alias, canonical] of Object.entries(effectiveAliases)) {
    const cur = normalized[canonical];
    const isReplaceSearch =
      canonical === "search" && aliasMap === REPLACE_PARAM_ALIASES;
    const isCurEmpty =
      cur === undefined ||
      (cur === null && normalized[alias] !== null) ||
      (Array.isArray(cur) && cur.length === 0 && canonical === "columns") ||
      (typeof cur === "string" &&
        (isReplaceSearch ? cur.length === 0 : cur.trim() === "") &&
        EMPTY_STRING_FALLBACK_CANONICALS.has(canonical));
    const aliasVal = normalized[alias];
    const isAliasEmptyStr =
      typeof aliasVal === "string" &&
      (canonical === "replacement" ||
      canonical === "separator" ||
      canonical === "characters"
        ? false
        : canonical === "delimiter" || isReplaceSearch
          ? aliasVal.length === 0
          : aliasVal.trim() === "");
    if (
      isCurEmpty &&
      aliasVal !== undefined &&
      aliasVal !== null &&
      !isAliasEmptyStr
    ) {
      normalized[canonical] = aliasVal;
    }
  }
}

export function preprocessTextToolParams(
  params: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (isMapInstance(params)) {
    params = mapToRecord(params);
  }
  if (!isRecord(params)) return params;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    normalized[
      key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
    ] = value;
  }
  applyAliasMapping(normalized, aliasMap);

  unwrapSingleStringEntry(normalized, "table", "tableName");
  if (aliasMap !== CONCAT_PARAM_ALIASES) {
    unwrapSingleStringEntry(normalized, "column", "columnName");
  }
  for (const k of [
    "schema",
    "mode",
    "algorithm",
    "pattern",
    "customPattern",
    "customFlags",
    "flags",
    "search",
    "text",
  ]) {
    unwrapSingleStringEntry(normalized, k);
  }

  normalizeRegexInputs(normalized, aliasMap);
  inferTableAndColumnFromDottedRefs(
    normalized,
    aliasMap === SENTIMENT_PARAM_ALIASES,
    aliasMap === CONCAT_PARAM_ALIASES || aliasMap === SENTIMENT_PARAM_ALIASES,
  );
  applyExplicitSchemaToTable(normalized);
  normalizeConditionsAndWhereClause(normalized);

  return normalized;
}
