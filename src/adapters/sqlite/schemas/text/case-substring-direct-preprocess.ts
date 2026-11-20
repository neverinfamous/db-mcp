/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Case & Substring Tools
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode positional/swapped-schema heuristics, while
 * resolving documented registration aliases (including documented snake_case keys)
 * literally with canonical-over-alias precedence.
 */

import {
  extractDirectReplaceTrimDottedContext,
  preprocessDirectTransformToolInput,
} from "./replace-trim-direct-preprocess.js";

/** Sentinel value emitted when input contains non-plain JS objects or dirty containers. */
export const INVALID_CASE_SUBSTRING_INPUT = Symbol(
  "INVALID_CASE_SUBSTRING_INPUT",
);

export { extractDirectReplaceTrimDottedContext as extractDirectCaseSubstringDottedContext };

const CASE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  column_names: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  caseMode: "mode",
  case_mode: "mode",
  case: "mode",
  type: "mode",
  operation: "mode",
  action: "mode",
  format: "mode",
  to: "mode",
  direction: "mode",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const SUBSTRING_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  column_names: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  startIndex: "start",
  start_index: "start",
  startPos: "start",
  start_pos: "start",
  position: "start",
  pos: "start",
  from: "start",
  index: "start",
  len: "length",
  count: "length",
  size: "length",
  numChars: "length",
  num_chars: "length",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const CASE_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

const SUBSTRING_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "length",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

const CASE_BLANK_CANONICAL_FALLBACK_KEYS = new Set(["mode"]);

/**
 * Direct MCP preprocessor for `sqlite_text_case`.
 */
export function preprocessCaseDirectParams(raw: unknown): unknown {
  return preprocessDirectTransformToolInput(raw, {
    invalidSentinel: INVALID_CASE_SUBSTRING_INPUT,
    aliasMap: CASE_DIRECT_ALIAS_MAP,
    optionalNullableKeys: CASE_DIRECT_OPTIONAL_NULLABLE_KEYS,
    requiredKeys: ["table", "column", "mode"],
    normalizeNegZeroKeys: ["limit", "offset"],
    allowBlankCanonicalFallbackKeys: CASE_BLANK_CANONICAL_FALLBACK_KEYS,
  });
}

/**
 * Direct MCP preprocessor for `sqlite_text_substring`.
 */
export function preprocessSubstringDirectParams(raw: unknown): unknown {
  return preprocessDirectTransformToolInput(raw, {
    invalidSentinel: INVALID_CASE_SUBSTRING_INPUT,
    aliasMap: SUBSTRING_DIRECT_ALIAS_MAP,
    optionalNullableKeys: SUBSTRING_DIRECT_OPTIONAL_NULLABLE_KEYS,
    requiredKeys: ["table", "column", "start"],
    normalizeNegZeroKeys: ["start", "length", "limit", "offset"],
  });
}
