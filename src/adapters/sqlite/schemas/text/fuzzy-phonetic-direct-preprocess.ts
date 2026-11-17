/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Fuzzy & Phonetic Match
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode positional/swapped-schema heuristics, while
 * resolving documented registration aliases (including documented snake_case keys)
 * literally with canonical-over-alias precedence.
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
export const INVALID_FUZZY_PHONETIC_INPUT = Symbol(
  "INVALID_FUZZY_PHONETIC_INPUT",
);

/** Re-export shared omitted-table dotted column context extractor. */
export const extractDirectSearchDottedContext =
  extractDirectReplaceTrimDottedContext;

const DIRECT_COL_ARRAY_KEYS = new Set([
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
]);

const COMMON_SEARCH_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  query: "search",
  searchTerm: "search",
  search_term: "search",
  term: "search",
  pattern: "search",
  text: "search",
  value: "search",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const FUZZY_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_SEARCH_DIRECT_ALIAS_MAP,
  max_distance: "maxDistance",
  distance: "maxDistance",
  maxDist: "maxDistance",
  max_dist: "maxDistance",
  editDistance: "maxDistance",
  edit_distance: "maxDistance",
  threshold: "maxDistance",
  tokenized: "tokenize",
  splitWords: "tokenize",
  split_words: "tokenize",
};

const PHONETIC_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_SEARCH_DIRECT_ALIAS_MAP,
  algo: "algorithm",
  phoneticAlgorithm: "algorithm",
  phonetic_algorithm: "algorithm",
  method: "algorithm",
  type: "algorithm",
  mode: "algorithm",
  include_row_data: "includeRowData",
  includeRow: "includeRowData",
  include_row: "includeRowData",
  returnRowData: "includeRowData",
  return_row_data: "includeRowData",
  fullRow: "includeRowData",
  full_row: "includeRowData",
};

const EMPTY_STRING_FALLBACK_KEYS = new Set([
  "table",
  "column",
  "schema",
  "algorithm",
]);

const FUZZY_DIRECT_OPTIONAL_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "maxDistance",
  "tokenize",
  "limit",
  "offset",
] as const;

const PHONETIC_DIRECT_OPTIONAL_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "algorithm",
  "includeRowData",
  "limit",
  "offset",
] as const;

function resolveSearchDirectAliases(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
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
      (EMPTY_STRING_FALLBACK_KEYS.has(canonicalKey) &&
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

function preprocessDirectSearchInput(
  raw: unknown,
  aliasMap: Readonly<Record<string, string>>,
  optionalNullableKeys: readonly string[],
  numericKeys: readonly string[],
): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FUZZY_PHONETIC_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveSearchDirectAliases(obj, aliasMap);
  normalizeDirectWherePolymorphism(obj);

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

  for (const key of optionalNullableKeys) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "column", "search"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }
  for (const numKey of numericKeys) {
    const val = obj[numKey];
    if (typeof val === "number" && Object.is(val, -0)) {
      obj[numKey] = 0;
    }
  }

  return obj;
}

/**
 * Direct MCP registration guard for `conditions` on `sqlite_fuzzy_match` and
 * `sqlite_phonetic_match`. Converts `null` to `undefined` and rejects dirty
 * objects/containers (`Date`, `RegExp`, `Set`, `Map`, TypedArrays, Symbols).
 */
export function coerceDirectSearchConditionsGuard(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyRegexValue(val, false)) {
    return INVALID_FUZZY_PHONETIC_INPUT;
  }
  return val;
}

/**
 * Direct MCP preprocessor for `sqlite_fuzzy_match`.
 */
export function preprocessFuzzyDirectParams(raw: unknown): unknown {
  return preprocessDirectSearchInput(
    raw,
    FUZZY_DIRECT_ALIAS_MAP,
    FUZZY_DIRECT_OPTIONAL_KEYS,
    ["maxDistance", "limit", "offset"],
  );
}

/**
 * Direct MCP preprocessor for `sqlite_phonetic_match`.
 */
export function preprocessPhoneticDirectParams(raw: unknown): unknown {
  return preprocessDirectSearchInput(
    raw,
    PHONETIC_DIRECT_ALIAS_MAP,
    PHONETIC_DIRECT_OPTIONAL_KEYS,
    ["limit", "offset"],
  );
}
