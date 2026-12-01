/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_fts_match_info`.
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
  copySafeOwnRegexProps,
  hasDeepDirtyRegexValue,
} from "../text/regex-direct-preprocess.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  normalizeDirectFtsColumnsInput,
  normalizeDirectFtsRecordKeys,
  normalizeDirectNegZero,
  omitFtsKeys,
  omitNullValue,
  pickDirectFtsAlias,
} from "./direct-preprocess.js";

/** Sentinel emitted when `sqlite_fts_match_info` input contains non-plain JS objects or dirty containers. */
export const INVALID_FTS_MATCH_INFO_INPUT = Symbol(
  "INVALID_FTS_MATCH_INFO_INPUT",
);

export const FTS_MATCH_INFO_CONSUMED_KEYS = [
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

export const FTS_MATCH_INFO_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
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

const STRICT_NUMERIC_TOKEN_RE =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function normalizeDirectBm25WeightsInput(rawWeights: unknown): unknown {
  if (Array.isArray(rawWeights)) {
    return rawWeights.map((item: unknown) =>
      typeof item === "number" && Object.is(item, -0) ? 0 : item,
    );
  }
  if (typeof rawWeights === "string") {
    const trimmed = rawWeights.trim();
    if (trimmed === "") {
      return rawWeights;
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item: unknown) =>
            typeof item === "number" && Object.is(item, -0) ? 0 : item,
          );
        }
      } catch {
        return rawWeights;
      }
      return rawWeights;
    }
    if (trimmed.includes(",")) {
      const parts = trimmed.split(",").map((s) => s.trim());
      if (parts.some((p) => p.length === 0)) {
        return rawWeights;
      }
      const parsedNums: number[] = [];
      for (const p of parts) {
        if (!STRICT_NUMERIC_TOKEN_RE.test(p)) {
          return rawWeights;
        }
        const n = Number(p);
        if (!Number.isFinite(n)) {
          return rawWeights;
        }
        parsedNums.push(Object.is(n, -0) ? 0 : n);
      }
      return parsedNums;
    }
  }
  return rawWeights;
}

function assignDirectFtsMatchInfoCoreFields(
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
  const rawColumns = omitNullValue(
    pickDirectFtsAlias(
      normalized["columns"],
      normalized["cols"],
      normalized["columnNames"],
      normalized["column"],
      normalized["col"],
      normalized["field"],
      normalized["fields"],
    ),
  );
  const columnsVal =
    rawColumns !== undefined
      ? normalizeDirectFtsColumnsInput(rawColumns)
      : undefined;

  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (columnsVal !== undefined) rest["columns"] = columnsVal;
}

function assignDirectFtsMatchInfoOptionFields(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const formatVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["format"],
      normalized["scoring"],
      normalized["mode"],
      normalized["rankFormat"],
    ),
  );
  const rawBm25Weights = omitNullValue(
    pickDirectFtsAlias(
      normalized["bm25Weights"],
      normalized["weights"],
      normalized["columnWeights"],
    ),
  );
  const bm25WeightsVal =
    rawBm25Weights !== undefined
      ? normalizeDirectBm25WeightsInput(rawBm25Weights)
      : undefined;
  const includeRowDataVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["includeRowData"],
      normalized["includeRow"],
      normalized["returnRowData"],
      normalized["fullRow"],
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

  if (formatVal !== undefined) rest["format"] = formatVal;
  if (bm25WeightsVal !== undefined) rest["bm25Weights"] = bm25WeightsVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
}

/** Direct MCP preprocessor for `sqlite_fts_match_info`. */
export function preprocessFtsMatchInfoDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FTS_MATCH_INFO_INPUT;
  }

  const normalized = normalizeDirectFtsRecordKeys(
    copySafeOwnRegexProps(raw),
    FTS_MATCH_INFO_SNAKE_TO_CAMEL,
  );
  const rest = omitFtsKeys(normalized, FTS_MATCH_INFO_CONSUMED_KEYS);
  assignDirectFtsMatchInfoCoreFields(normalized, rest);
  assignDirectFtsMatchInfoOptionFields(normalized, rest);
  return rest;
}
