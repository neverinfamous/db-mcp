/**
 * Preprocessing & Alias Normalization for `sqlite_fts_headline`.
 *
 * Unwraps tuple/Map Code Mode payloads, normalizes snake_case and alias keys
 * with canonical-first precedence, unwraps single-element column arrays/Sets,
 * derives qualified tables from columns when omitted, strips consumed aliases
 * for `.strict()` validation, and rejects non-plain JavaScript objects.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers-preprocess-core.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  normalizeFtsRecordKeys,
  omitFtsKeys,
} from "../fts/rebuild-preprocess.js";
import { omitNullValue } from "../fts/search-preprocess.js";
import { hasNonPlainObjectValue } from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  pickAliasValue,
  unwrapSingleElement,
} from "./search-helpers.js";

/** Sentinel emitted when input contains disallowed non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`). */
export const INVALID_FTS_HEADLINE_INPUT = Symbol("INVALID_FTS_HEADLINE_INPUT");

const FTS_HEADLINE_CONSUMED_KEYS = [
  ...FTS_TABLE_CANONICAL_AND_ALIASES,
  ...FTS_SCHEMA_CANONICAL_AND_ALIASES,
  "query",
  "search",
  "searchTerm",
  "search_term",
  "term",
  "q",
  "text",
  "match",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "startSel",
  "start_sel",
  "startMarker",
  "start_marker",
  "openTag",
  "open_tag",
  "startTag",
  "start_tag",
  "stopSel",
  "stop_sel",
  "stopMarker",
  "stop_marker",
  "endSel",
  "end_sel",
  "closeTag",
  "close_tag",
  "stopTag",
  "stop_tag",
  "snippetWords",
  "snippet_words",
  "maxWords",
  "max_words",
  "maxTokens",
  "max_tokens",
  "words",
  "tokens",
  "snippetTokens",
  "snippet_tokens",
  "contextWords",
  "context_words",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
  "includeRowData",
  "include_row_data",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
] as const;

const FTS_HEADLINE_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
  table_name: "tableName",
  fts_table: "ftsTable",
  search_term: "searchTerm",
  column_name: "columnName",
  column_names: "columnNames",
  start_sel: "startSel",
  start_marker: "startMarker",
  open_tag: "openTag",
  start_tag: "startTag",
  stop_sel: "stopSel",
  stop_marker: "stopMarker",
  end_sel: "endSel",
  close_tag: "closeTag",
  stop_tag: "stopTag",
  snippet_words: "snippetWords",
  max_words: "maxWords",
  max_tokens: "maxTokens",
  snippet_tokens: "snippetTokens",
  context_words: "contextWords",
  max_results: "maxResults",
  max_rows: "maxRows",
  top_k: "topK",
  include_row_data: "includeRowData",
  include_row: "includeRow",
  return_row_data: "returnRowData",
  full_row: "fullRow",
};

function unwrapHeadlineColumnValue(rawVal: unknown): unknown {
  const unwrapped =
    rawVal instanceof Set ||
    Object.prototype.toString.call(rawVal) === "[object Set]"
      ? Array.from(rawVal as Iterable<unknown>)
      : rawVal;
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.length === 1 && typeof parsed[0] === "string"
            ? parsed[0]
            : parsed.length === 0
              ? ""
              : parsed;
        }
      } catch {
        return unwrapped;
      }
    }
    return unwrapped;
  }
  if (Array.isArray(unwrapped)) {
    return unwrapped.length === 1 && typeof unwrapped[0] === "string"
      ? unwrapped[0]
      : unwrapped.length === 0
        ? ""
        : unwrapped;
  }
  return unwrapped;
}

function pickNullishAlias(...vals: unknown[]): unknown {
  for (const val of vals) {
    if (val !== undefined && val !== null) {
      return val;
    }
  }
  return undefined;
}

/** Preprocess `sqlite_fts_headline` input before strict post-preprocess validation. */
export function preprocessFtsHeadlineInput(rawVal: unknown): unknown {
  if (hasNonPlainObjectValue(rawVal)) {
    return INVALID_FTS_HEADLINE_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapTextTupleOrMapParams(rawVal, "ftsHeadline");
  if (hasNonPlainObjectValue(unwrapped)) {
    return INVALID_FTS_HEADLINE_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_HEADLINE_SNAKE_TO_CAMEL,
  );

  let effectiveTable = pickAliasValue(
    unwrapSingleElement(normalized["table"]),
    unwrapSingleElement(normalized["tableName"]),
    unwrapSingleElement(normalized["ftsTable"]),
    unwrapSingleElement(normalized["name"]),
    unwrapSingleElement(normalized["tbl"]),
  );

  let columnVal = pickAliasValue(
    unwrapHeadlineColumnValue(normalized["column"]),
    unwrapHeadlineColumnValue(normalized["columnName"]),
    unwrapHeadlineColumnValue(normalized["col"]),
    unwrapHeadlineColumnValue(normalized["field"]),
    unwrapHeadlineColumnValue(normalized["columns"]),
    unwrapHeadlineColumnValue(normalized["columnNames"]),
    unwrapHeadlineColumnValue(normalized["cols"]),
    unwrapHeadlineColumnValue(normalized["fields"]),
  );

  // Only derive `table` from a qualified `column` when `table` was omitted
  // so dotted table names (e.g. `"dot.fts"`) stay intact when `column` is absent.
  if (
    (effectiveTable === undefined || effectiveTable === null) &&
    typeof columnVal === "string" &&
    columnVal.includes(".")
  ) {
    const derived = deriveTableFromQualifiedColumn(undefined, columnVal);
    effectiveTable = derived.table;
    columnVal = derived.column;
  }

  const tableVal = omitNullValue(effectiveTable);
  const resolvedColumnVal = omitNullValue(columnVal);

  const schemaVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["schema"]),
      unwrapSingleElement(normalized["database"]),
      unwrapSingleElement(normalized["db"]),
      unwrapSingleElement(normalized["alias"]),
    ),
  );

  const queryVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["query"]),
      unwrapSingleElement(normalized["search"]),
      unwrapSingleElement(normalized["searchTerm"]),
      unwrapSingleElement(normalized["term"]),
      unwrapSingleElement(normalized["q"]),
      unwrapSingleElement(normalized["text"]),
      unwrapSingleElement(normalized["match"]),
    ),
  );

  // Preserve intentional empty markers (`startSel: ""`, `stopSel: ""`) while
  // still allowing `null` to fall back to aliases or defaults.
  const startSelVal = omitNullValue(
    pickNullishAlias(
      unwrapSingleElement(normalized["startSel"]),
      unwrapSingleElement(normalized["startMarker"]),
      unwrapSingleElement(normalized["openTag"]),
      unwrapSingleElement(normalized["startTag"]),
    ),
  );

  const stopSelVal = omitNullValue(
    pickNullishAlias(
      unwrapSingleElement(normalized["stopSel"]),
      unwrapSingleElement(normalized["stopMarker"]),
      unwrapSingleElement(normalized["endSel"]),
      unwrapSingleElement(normalized["closeTag"]),
      unwrapSingleElement(normalized["stopTag"]),
    ),
  );

  const snippetWordsVal = omitNullValue(
    pickAliasValue(
      normalized["snippetWords"],
      normalized["maxWords"],
      normalized["maxTokens"],
      normalized["words"],
      normalized["tokens"],
      normalized["snippetTokens"],
      normalized["contextWords"],
    ),
  );

  const limitVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["limit"]),
      unwrapSingleElement(normalized["maxResults"]),
      unwrapSingleElement(normalized["maxRows"]),
      unwrapSingleElement(normalized["topK"]),
    ),
  );

  const offsetVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["offset"]),
      unwrapSingleElement(normalized["skip"]),
    ),
  );

  const includeRowDataVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["includeRowData"]),
      unwrapSingleElement(normalized["includeRow"]),
      unwrapSingleElement(normalized["returnRowData"]),
      unwrapSingleElement(normalized["fullRow"]),
    ),
  );

  const rest = omitFtsKeys(normalized, FTS_HEADLINE_CONSUMED_KEYS);

  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (resolvedColumnVal !== undefined) rest["column"] = resolvedColumnVal;
  if (startSelVal !== undefined) rest["startSel"] = startSelVal;
  if (stopSelVal !== undefined) rest["stopSel"] = stopSelVal;
  if (snippetWordsVal !== undefined) rest["snippetWords"] = snippetWordsVal;
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }

  return hasNonPlainObjectValue(rest) ? INVALID_FTS_HEADLINE_INPUT : rest;
}
