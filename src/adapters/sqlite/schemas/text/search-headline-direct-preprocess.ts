/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_fts_headline`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode coercions or omitted-table derivation, while
 * resolving documented registration aliases literally with canonical precedence.
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  normalizeDirectFtsRecordKeys,
  normalizeDirectNegZero,
  omitFtsKeys,
  omitNullValue,
  pickDirectFtsAlias,
} from "../fts/direct-preprocess.js";
import {
  copySafeOwnRegexProps,
  hasDeepDirtyRegexValue,
} from "./regex-direct-preprocess.js";

/** Sentinel emitted when `sqlite_fts_headline` input contains non-plain JS objects or dirty containers. */
export const INVALID_FTS_HEADLINE_INPUT = Symbol(
  "INVALID_FTS_HEADLINE_INPUT",
);

export const FTS_HEADLINE_CONSUMED_KEYS = [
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

export const FTS_HEADLINE_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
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

function normalizeDirectHeadlineColumnInput(rawVal: unknown): unknown {
  if (Array.isArray(rawVal)) {
    if (rawVal.length === 0) {
      return "";
    }
    if (rawVal.length === 1 && typeof rawVal[0] === "string") {
      return rawVal[0];
    }
  }
  return rawVal;
}

function assignHeadlineDirectCoreAndMarkers(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const tableVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["table"],
      normalized["tableName"],
      normalized["ftsTable"],
      normalized["name"],
      normalized["tbl"],
    ),
  );
  const schemaVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["schema"],
      normalized["database"],
      normalized["db"],
      normalized["alias"],
    ),
  );
  const queryVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["query"],
      normalized["search"],
      normalized["searchTerm"],
      normalized["term"],
      normalized["q"],
      normalized["text"],
      normalized["match"],
    ),
  );
  const rawColumn = omitNullValue(
    pickDirectFtsAlias(
      normalized["column"],
      normalized["columnName"],
      normalized["col"],
      normalized["field"],
      normalized["columns"],
      normalized["columnNames"],
      normalized["cols"],
      normalized["fields"],
    ),
  );
  const columnVal =
    rawColumn !== undefined
      ? normalizeDirectHeadlineColumnInput(rawColumn)
      : undefined;
  const startSelVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["startSel"],
      normalized["startMarker"],
      normalized["openTag"],
      normalized["startTag"],
    ),
  );
  const stopSelVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["stopSel"],
      normalized["stopMarker"],
      normalized["endSel"],
      normalized["closeTag"],
      normalized["stopTag"],
    ),
  );
  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (columnVal !== undefined) rest["column"] = columnVal;
  if (startSelVal !== undefined) rest["startSel"] = startSelVal;
  if (stopSelVal !== undefined) rest["stopSel"] = stopSelVal;
}

/** Direct MCP preprocessor for `sqlite_fts_headline`. */
export function preprocessFtsHeadlineDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FTS_HEADLINE_INPUT;
  }

  const normalized = normalizeDirectFtsRecordKeys(
    copySafeOwnRegexProps(raw),
    FTS_HEADLINE_SNAKE_TO_CAMEL,
  );
  const rest = omitFtsKeys(normalized, FTS_HEADLINE_CONSUMED_KEYS);
  assignHeadlineDirectCoreAndMarkers(normalized, rest);

  const snippetWordsVal = normalizeDirectNegZero(
    omitNullValue(
      pickDirectFtsAlias(
        normalized["snippetWords"],
        normalized["maxWords"],
        normalized["maxTokens"],
        normalized["words"],
        normalized["tokens"],
        normalized["snippetTokens"],
        normalized["contextWords"],
      ),
    ),
  );
  const limitVal = normalizeDirectNegZero(
    omitNullValue(
      pickDirectFtsAlias(
        normalized["limit"],
        normalized["maxResults"],
        normalized["maxRows"],
        normalized["topK"],
      ),
    ),
  );
  const offsetVal = normalizeDirectNegZero(
    omitNullValue(pickDirectFtsAlias(normalized["offset"], normalized["skip"])),
  );
  const includeRowDataVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["includeRowData"],
      normalized["includeRow"],
      normalized["returnRowData"],
      normalized["fullRow"],
    ),
  );

  if (snippetWordsVal !== undefined) rest["snippetWords"] = snippetWordsVal;
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }

  return rest;
}
