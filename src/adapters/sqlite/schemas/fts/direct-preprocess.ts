/**
 * Direct MCP Input Preprocessing & Shared FTS Constants
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode coercions or target-derivation heuristics, while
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
import { splitTopLevelCommaList } from "./helpers-and-outputs.js";

/** Sentinel emitted when `sqlite_fts_rebuild` input contains non-plain objects or dirty containers. */
export const INVALID_FTS_REBUILD_INPUT = Symbol("INVALID_FTS_REBUILD_INPUT");

/** Sentinel emitted when `sqlite_fts_search` input contains non-plain objects or dirty containers. */
export const INVALID_FTS_SEARCH_INPUT = Symbol("INVALID_FTS_SEARCH_INPUT");

export const FTS_TABLE_CANONICAL_AND_ALIASES = [
  "table",
  "tableName",
  "ftsTable",
  "table_name",
  "fts_table",
  "name",
  "tbl",
] as const;

export const FTS_SCHEMA_CANONICAL_AND_ALIASES = [
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const FTS_REBUILD_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
  table_name: "tableName",
  fts_table: "ftsTable",
};

export const FTS_SEARCH_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
  table_name: "tableName",
  fts_table: "ftsTable",
  search_term: "searchTerm",
  column_names: "columnNames",
  include_highlight: "includeHighlight",
  include_row_data: "includeRowData",
  include_row: "includeRow",
  return_row_data: "returnRowData",
  full_row: "fullRow",
  include_facets: "includeFacets",
  return_facets: "returnFacets",
  max_results: "maxResults",
  max_rows: "maxRows",
  top_k: "topK",
};

export const FTS_SEARCH_CONSUMED_KEYS = [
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
  "cursor",
  "highlight",
  "snippets",
  "includeHighlight",
  "include_highlight",
  "includeRowData",
  "include_row_data",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
  "includeFacets",
  "include_facets",
  "facets",
  "returnFacets",
  "return_facets",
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

/**
 * Normalize recognized snake_case keys onto their camelCase alias names while
 * giving explicit camelCase keys precedence and falling back on `undefined`/`null`
 * or blank strings when a non-blank snake_case alias is supplied.
 */
export function normalizeFtsRecordKeys(
  raw: Record<string, unknown>,
  snakeToCamel: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(snakeToCamel, key)) {
      normalized[key] = value;
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    const camelKey = snakeToCamel[key];
    if (camelKey === undefined) continue;
    const existing = normalized[camelKey];
    const isBlankExisting =
      typeof existing === "string" &&
      existing.trim() === "" &&
      typeof value === "string" &&
      value.trim() !== "";
    if (existing === undefined || existing === null || isBlankExisting) {
      normalized[camelKey] = value;
    }
  }
  return normalized;
}

/** Return a shallow clone without specified keys so `.strict()` catches only unrecognized extras. */
export function omitFtsKeys(
  obj: Record<string, unknown>,
  keysToOmit: Iterable<string>,
): Record<string, unknown> {
  const omitSet = new Set(keysToOmit);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!omitSet.has(key)) {
      out[key] = value;
    }
  }
  return out;
}

export function omitNullValue(val: unknown): unknown {
  return val === null ? undefined : val;
}

export function normalizeDirectNegZero(val: unknown): unknown {
  return typeof val === "number" && Object.is(val, -0) ? 0 : val;
}

export function normalizeDirectFtsColumnsInput(rawColumns: unknown): unknown {
  if (Array.isArray(rawColumns)) {
    return rawColumns;
  }

  if (typeof rawColumns === "string") {
    const trimmed = rawColumns.trim();
    if (trimmed === "") {
      return [rawColumns];
    }
    if (
      trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      (trimmed.includes('"') || trimmed.includes(",") || trimmed === "[]")
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [rawColumns];
      } catch {
        return [rawColumns];
      }
    }
    if (trimmed.includes(",")) {
      const splitParts = splitTopLevelCommaList(trimmed);
      if (splitParts.length > 1) {
        return splitParts;
      }
    }
    return [rawColumns];
  }

  return rawColumns;
}

/**
 * Direct MCP snake_case -> camelCase normalization without blank-string fallback:
 * preserves explicit `""` / `"   "` camelCase values so canonical/camelCase fields
 * are never silently overridden by snake_case aliases.
 */
export function normalizeDirectFtsRecordKeys(
  raw: Record<string, unknown>,
  snakeToCamel: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(snakeToCamel, key)) {
      normalized[key] = value;
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    const camelKey = snakeToCamel[key];
    if (camelKey === undefined) continue;
    const existing = normalized[camelKey];
    if (existing === undefined || existing === null) {
      normalized[camelKey] = value;
    }
  }
  return normalized;
}

/**
 * Direct MCP alias picker: returns the first non-nullish value without skipping
 * blank strings (`""` / `"   "`), ensuring blank canonical overrides fail
 * validation instead of silently falling back to aliases.
 */
export function pickDirectFtsAlias(...vals: unknown[]): unknown {
  for (const v of vals) {
    if (v !== undefined && v !== null) {
      return v;
    }
  }
  return vals.find((v) => v !== undefined);
}

/** Direct MCP preprocessor for `sqlite_fts_rebuild`. */
export function preprocessFtsRebuildDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FTS_REBUILD_INPUT;
  }

  const normalized = normalizeDirectFtsRecordKeys(
    copySafeOwnRegexProps(raw),
    FTS_REBUILD_SNAKE_TO_CAMEL,
  );
  const tableVal = pickDirectFtsAlias(
    normalized["table"],
    normalized["tableName"],
    normalized["ftsTable"],
    normalized["name"],
    normalized["tbl"],
  );
  const pickedSchema = pickDirectFtsAlias(
    normalized["schema"],
    normalized["database"],
    normalized["db"],
    normalized["alias"],
  );
  const schemaVal = pickedSchema === null ? undefined : pickedSchema;

  const rest = omitFtsKeys(normalized, [
    ...FTS_TABLE_CANONICAL_AND_ALIASES,
    ...FTS_SCHEMA_CANONICAL_AND_ALIASES,
  ]);

  if (tableVal !== undefined && tableVal !== null) {
    rest["table"] = tableVal;
  }
  if (schemaVal !== undefined) {
    rest["schema"] = schemaVal;
  }

  return rest;
}

function assignDirectFtsSearchCoreFields(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const tableVal = pickDirectFtsAlias(
    normalized["table"],
    normalized["tableName"],
    normalized["ftsTable"],
    normalized["name"],
    normalized["tbl"],
  );
  const pickedSchema = pickDirectFtsAlias(
    normalized["schema"],
    normalized["database"],
    normalized["db"],
    normalized["alias"],
  );
  const schemaVal = pickedSchema === null ? undefined : pickedSchema;
  const queryVal = pickDirectFtsAlias(
    normalized["query"],
    normalized["search"],
    normalized["searchTerm"],
    normalized["term"],
    normalized["q"],
    normalized["text"],
    normalized["match"],
  );
  const rawColumns = pickDirectFtsAlias(
    normalized["columns"],
    normalized["cols"],
    normalized["columnNames"],
    normalized["column"],
    normalized["col"],
    normalized["field"],
    normalized["fields"],
  );
  const columnsVal =
    rawColumns !== undefined && rawColumns !== null
      ? normalizeDirectFtsColumnsInput(rawColumns)
      : undefined;

  if (tableVal !== undefined && tableVal !== null) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined && queryVal !== null) rest["query"] = queryVal;
  if (columnsVal !== undefined) rest["columns"] = columnsVal;
}

function assignDirectFtsSearchOptionFields(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const cursorVal = omitNullValue(normalized["cursor"]);
  const highlightVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["highlight"],
      normalized["snippets"],
      normalized["includeHighlight"],
    ),
  );
  const includeRowDataVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["includeRowData"],
      normalized["includeRow"],
      normalized["returnRowData"],
      normalized["fullRow"],
    ),
  );
  const includeFacetsVal = omitNullValue(
    pickDirectFtsAlias(
      normalized["includeFacets"],
      normalized["facets"],
      normalized["returnFacets"],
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

  if (cursorVal !== undefined) rest["cursor"] = cursorVal;
  if (highlightVal !== undefined) rest["highlight"] = highlightVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
  if (includeFacetsVal !== undefined) rest["includeFacets"] = includeFacetsVal;
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
}

/** Direct MCP preprocessor for `sqlite_fts_search`. */
export function preprocessFtsSearchDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FTS_SEARCH_INPUT;
  }

  const normalized = normalizeDirectFtsRecordKeys(
    copySafeOwnRegexProps(raw),
    FTS_SEARCH_SNAKE_TO_CAMEL,
  );
  const rest = omitFtsKeys(normalized, FTS_SEARCH_CONSUMED_KEYS);
  assignDirectFtsSearchCoreFields(normalized, rest);
  assignDirectFtsSearchOptionFields(normalized, rest);
  return rest;
}
