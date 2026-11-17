/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Replace & Trim Tools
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

/** Sentinel emitted when input contains non-plain JS objects or dirty containers. */
export const INVALID_REPLACE_TRIM_INPUT = Symbol("INVALID_REPLACE_TRIM_INPUT");

const DIRECT_TABLE_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
] as const;

const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;

const DIRECT_COL_ARRAY_KEYS = new Set([
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
]);

const DIRECT_COL_KEYS = [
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
] as const;

const REPLACE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  searchPattern: "search",
  search_pattern: "search",
  find: "search",
  from: "search",
  oldText: "search",
  old_text: "search",
  replaceWith: "replacement",
  replace_with: "replacement",
  replace: "replacement",
  with: "replacement",
  newText: "replacement",
  new_text: "replacement",
  to: "replacement",
  value: "replacement",
  expected_version: "expectedVersion",
  version: "expectedVersion",
  where_clause: "whereClause",
};

const TRIM_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  trimMode: "mode",
  trim_mode: "mode",
  side: "mode",
  direction: "mode",
  type: "mode",
  chars: "characters",
  char: "characters",
  trimChars: "characters",
  trim_chars: "characters",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const REPLACE_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "expectedVersion",
] as const;

const TRIM_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "mode",
  "characters",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

const EMPTY_STRING_FALLBACK_DIRECT_KEYS = new Set([
  "table",
  "column",
  "schema",
  "mode",
]);

function resolveReplaceTrimDirectAliases(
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
      (EMPTY_STRING_FALLBACK_DIRECT_KEYS.has(canonicalKey) &&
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
 * Extract omitted-table dotted column context for Direct MCP
 * `sqlite_text_replace` and `sqlite_text_trim`.
 */
export function extractDirectReplaceTrimDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  let schemaHint: string | undefined;
  for (const k of DIRECT_SCHEMA_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && v.trim() !== "") {
      schemaHint = v;
      break;
    }
  }
  let col: string | undefined;
  for (const k of DIRECT_COL_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && v.trim() !== "") {
      col = v;
      break;
    }
    if (
      DIRECT_COL_ARRAY_KEYS.has(k) &&
      Array.isArray(v) &&
      v.length === 1 &&
      typeof v[0] === "string" &&
      v[0].trim() !== ""
    ) {
      col = v[0];
      break;
    }
  }
  return {
    hasTable,
    schemaHint,
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

/**
 * Direct MCP preprocessor for `sqlite_text_replace`.
 */
export function preprocessReplaceDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_REPLACE_TRIM_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveReplaceTrimDirectAliases(obj, REPLACE_DIRECT_ALIAS_MAP);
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

  for (const key of REPLACE_DIRECT_OPTIONAL_NULLABLE_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "column", "search", "replacement"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }

  return obj;
}

/**
 * Direct MCP preprocessor for `sqlite_text_trim`.
 */
export function preprocessTrimDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_REPLACE_TRIM_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveReplaceTrimDirectAliases(obj, TRIM_DIRECT_ALIAS_MAP);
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

  for (const key of TRIM_DIRECT_OPTIONAL_NULLABLE_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "column"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }

  return obj;
}
