/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_text_sentiment`
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode positional/swapped-schema heuristics, while
 * resolving documented registration aliases literally with canonical-over-alias
 * precedence.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  copySafeOwnRegexProps,
  foldNonBlankSchemaIntoTable,
  hasDeepDirtyRegexValue,
  normalizeDirectWherePolymorphism,
  splitRegexDottedRef,
} from "./regex-direct-preprocess.js";
import { extractDirectReplaceTrimDottedContext } from "./replace-trim-direct-preprocess.js";

/** Sentinel emitted when input contains non-plain JS objects, dirty containers, or Symbols. */
export const INVALID_SENTIMENT_INPUT = Symbol("INVALID_SENTIMENT_INPUT");

/** Re-export shared omitted-table dotted column context extractor. */
export const extractDirectSentimentDottedContext =
  extractDirectReplaceTrimDottedContext;

const DIRECT_COL_ARRAY_KEYS = new Set([
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
]);

const SENTIMENT_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  return_words: "returnWords",
  words: "returnWords",
  includeWords: "returnWords",
  include_words: "returnWords",
  matchedWords: "returnWords",
  matched_words: "returnWords",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const SENTIMENT_EMPTY_FALLBACK_KEYS = new Set(["table", "column", "schema"]);

const SENTIMENT_DIRECT_OPTIONAL_KEYS = [
  "table",
  "column",
  "schema",
  "text",
  "returnWords",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

function resolveSentimentDirectAliases(obj: Record<string, unknown>): void {
  for (const [aliasKey, canonicalKey] of Object.entries(
    SENTIMENT_DIRECT_ALIAS_MAP,
  )) {
    if (!(aliasKey in obj)) continue;
    let aliasVal = obj[aliasKey];
    if (
      DIRECT_COL_ARRAY_KEYS.has(aliasKey) &&
      Array.isArray(aliasVal) &&
      aliasVal.length === 1 &&
      typeof aliasVal[0] === "string"
    ) {
      aliasVal = aliasVal[0];
    }
    const canonVal = obj[canonicalKey];
    const isCanonMissing =
      canonVal === undefined ||
      canonVal === null ||
      (SENTIMENT_EMPTY_FALLBACK_KEYS.has(canonicalKey) &&
        typeof canonVal === "string" &&
        canonVal.trim() === "" &&
        typeof aliasVal === "string" &&
        aliasVal.trim() !== "");
    if (isCanonMissing && aliasVal !== undefined && aliasVal !== null) {
      obj[canonicalKey] = aliasVal;
    }
    Reflect.deleteProperty(obj, aliasKey);
  }
}

/**
 * Direct MCP preprocessor for `sqlite_text_sentiment`.
 */
export function preprocessSentimentDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_SENTIMENT_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveSentimentDirectAliases(obj);
  normalizeDirectWherePolymorphism(obj);

  if (obj["text"] === undefined || obj["text"] === null) {
    if (obj["table"] === undefined && typeof obj["column"] === "string") {
      const split =
        splitRegexDottedRef(obj["column"]) ??
        splitRegexDottedRef(unquoteIdentifier(obj["column"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["column"] = split.column;
      }
    }
    foldNonBlankSchemaIntoTable(obj);
  }

  for (const key of SENTIMENT_DIRECT_OPTIONAL_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const numKey of ["limit", "offset"] as const) {
    const val = obj[numKey];
    if (typeof val === "number" && Object.is(val, -0)) {
      obj[numKey] = 0;
    }
  }

  return obj;
}
