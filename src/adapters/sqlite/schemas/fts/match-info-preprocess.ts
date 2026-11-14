/**
 * Preprocessing & Alias Normalization for `sqlite_fts_match_info`.
 *
 * Unwraps tuple/Map Code Mode payloads, normalizes snake_case and alias keys
 * with canonical-first precedence, derives qualified tables from columns when
 * omitted, strips consumed keys for `.strict()` validation, and rejects
 * non-plain JavaScript objects (while permitting numeric/BigInt TypedArrays
 * for `bm25Weights`).
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers-preprocess-core.js";
import { hasNonPlainObjectValue } from "../text/regex-preprocess.js";
import { pickAliasValue } from "../text/search-helpers.js";
import {
  isBigIntTypedArray,
  isNumericTypedArray,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  normalizeFtsRecordKeys,
  omitFtsKeys,
} from "./rebuild-preprocess.js";
import {
  deriveTableFromQualifiedFtsColumns,
  normalizeFtsColumnsInput,
  omitNullValue,
} from "./search-preprocess.js";

/** Sentinel emitted when raw or preprocessed input contains disallowed non-plain JS objects. */
export const INVALID_FTS_MATCH_INFO_INPUT = Symbol(
  "INVALID_FTS_MATCH_INFO_INPUT",
);

const BM25_WEIGHT_KEYS = new Set([
  "bm25Weights",
  "bm25_weights",
  "weights",
  "columnWeights",
  "column_weights",
]);

const FTS_MATCH_INFO_CONSUMED_KEYS = [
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
  "columns",
  "cols",
  "columnNames",
  "column_names",
  "column",
  "col",
  "field",
  "fields",
  "format",
  "scoring",
  "mode",
  "rankFormat",
  "rank_format",
  "bm25Weights",
  "bm25_weights",
  "weights",
  "columnWeights",
  "column_weights",
  "includeRowData",
  "include_row_data",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
] as const;

const FTS_MATCH_INFO_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
  table_name: "tableName",
  fts_table: "ftsTable",
  search_term: "searchTerm",
  column_names: "columnNames",
  rank_format: "rankFormat",
  bm25_weights: "bm25Weights",
  column_weights: "columnWeights",
  include_row_data: "includeRowData",
  include_row: "includeRow",
  return_row_data: "returnRowData",
  full_row: "fullRow",
  max_results: "maxResults",
  max_rows: "maxRows",
  top_k: "topK",
};

function isAllowedWeightsTypedArray(val: unknown): boolean {
  return isNumericTypedArray(val) || isBigIntTypedArray(val);
}

function hasInvalidFtsMatchInfoValue(val: unknown): boolean {
  if (val instanceof Map) {
    for (const [k, v] of val.entries()) {
      if (hasNonPlainObjectValue(k)) return true;
      if (
        typeof k === "string" &&
        BM25_WEIGHT_KEYS.has(k) &&
        isAllowedWeightsTypedArray(v)
      ) {
        continue;
      }
      if (hasNonPlainObjectValue(v)) return true;
    }
    return false;
  }
  if (!isRecord(val)) {
    return hasNonPlainObjectValue(val);
  }
  for (const [k, v] of Object.entries(val)) {
    if (BM25_WEIGHT_KEYS.has(k) && isAllowedWeightsTypedArray(v)) {
      continue;
    }
    if (hasNonPlainObjectValue(v)) return true;
  }
  return false;
}

/** Preprocess `sqlite_fts_match_info` input before strict post-preprocess validation. */
export function preprocessFtsMatchInfoInput(rawVal: unknown): unknown {
  if (hasInvalidFtsMatchInfoValue(rawVal)) {
    return INVALID_FTS_MATCH_INFO_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapTextTupleOrMapParams(rawVal, "ftsMatchInfo");
  if (hasInvalidFtsMatchInfoValue(unwrapped)) {
    return INVALID_FTS_MATCH_INFO_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_MATCH_INFO_SNAKE_TO_CAMEL,
  );

  const rawTable = pickAliasValue(
    unwrapSingleScalar(normalized["table"]),
    unwrapSingleScalar(normalized["tableName"]),
    unwrapSingleScalar(normalized["ftsTable"]),
    unwrapSingleScalar(normalized["name"]),
    unwrapSingleScalar(normalized["tbl"]),
  );

  const schemaVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["schema"]),
      unwrapSingleScalar(normalized["database"]),
      unwrapSingleScalar(normalized["db"]),
      unwrapSingleScalar(normalized["alias"]),
    ),
  );

  const queryVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["query"]),
      unwrapSingleScalar(normalized["search"]),
      unwrapSingleScalar(normalized["searchTerm"]),
      unwrapSingleScalar(normalized["term"]),
      unwrapSingleScalar(normalized["q"]),
      unwrapSingleScalar(normalized["text"]),
      unwrapSingleScalar(normalized["match"]),
    ),
  );

  const rawColumns = omitNullValue(
    pickAliasValue(
      normalized["columns"],
      normalized["cols"],
      normalized["columnNames"],
      normalized["column"],
      normalized["col"],
      normalized["field"],
      normalized["fields"],
    ),
  );
  const normalizedCols =
    rawColumns !== undefined ? normalizeFtsColumnsInput(rawColumns) : undefined;
  const derived = deriveTableFromQualifiedFtsColumns(rawTable, normalizedCols);
  const tableVal = omitNullValue(derived.table);
  const columnsVal = omitNullValue(derived.columns);

  const formatVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["format"]),
      unwrapSingleScalar(normalized["scoring"]),
      unwrapSingleScalar(normalized["mode"]),
      unwrapSingleScalar(normalized["rankFormat"]),
    ),
  );

  const bm25WeightsVal = omitNullValue(
    pickAliasValue(
      normalized["bm25Weights"],
      normalized["weights"],
      normalized["columnWeights"],
    ),
  );

  const includeRowDataVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["includeRowData"]),
      unwrapSingleScalar(normalized["includeRow"]),
      unwrapSingleScalar(normalized["returnRowData"]),
      unwrapSingleScalar(normalized["fullRow"]),
    ),
  );

  const limitVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["limit"]),
      unwrapSingleScalar(normalized["maxResults"]),
      unwrapSingleScalar(normalized["maxRows"]),
      unwrapSingleScalar(normalized["topK"]),
    ),
  );

  const offsetVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["offset"]),
      unwrapSingleScalar(normalized["skip"]),
    ),
  );

  const rest = omitFtsKeys(normalized, FTS_MATCH_INFO_CONSUMED_KEYS);

  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (columnsVal !== undefined) rest["columns"] = columnsVal;
  if (formatVal !== undefined) rest["format"] = formatVal;
  if (bm25WeightsVal !== undefined) rest["bm25Weights"] = bm25WeightsVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;

  return hasInvalidFtsMatchInfoValue(rest)
    ? INVALID_FTS_MATCH_INFO_INPUT
    : rest;
}
