/**
 * Preprocessing & Alias Normalization for `sqlite_fts_search`.
 *
 * Unwraps tuple/Map Code Mode payloads, parses CSV/JSON column lists, derives
 * qualified table references when omitted, strips consumed aliases for `.strict()`
 * validation, and rejects non-plain JavaScript objects.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers-preprocess-core.js";
import { hasNonPlainObjectValue } from "../text/regex-preprocess.js";
import {
  pickFtsAlias,
  splitTopLevelCommaList,
  splitUnquotedDots,
  stripSurroundingQuotes,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";
import {
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  normalizeFtsRecordKeys,
  omitFtsKeys,
  resolveFtsSchemaAliasValue,
  resolveFtsTableAliasValue,
} from "./rebuild-preprocess.js";

export const INVALID_FTS_SEARCH_INPUT = Symbol("INVALID_FTS_SEARCH_INPUT");

const FTS_SEARCH_CONSUMED_KEYS = [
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

const FTS_SEARCH_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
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

export function normalizeFtsColumnsInput(rawColumns: unknown): unknown {
  const columns: unknown =
    rawColumns instanceof Set ||
    Object.prototype.toString.call(rawColumns) === "[object Set]"
      ? Array.from(rawColumns as Iterable<unknown>)
      : rawColumns;

  if (Array.isArray(columns)) {
    return columns.flatMap((item: unknown): unknown[] => {
      const unwrappedItem = unwrapSingleScalar(item);
      if (typeof unwrappedItem === "string") {
        const trimmedItem = unwrappedItem.trim();
        if (
          trimmedItem.startsWith("[") &&
          trimmedItem.endsWith("]") &&
          (trimmedItem.includes('"') ||
            trimmedItem.includes(",") ||
            trimmedItem === "[]")
        ) {
          try {
            const parsed: unknown = JSON.parse(trimmedItem);
            if (Array.isArray(parsed)) return parsed as unknown[];
          } catch {
            // fall through
          }
        }
        if (trimmedItem.includes(",")) {
          const parts = splitTopLevelCommaList(trimmedItem).filter(
            (s) => s.length > 0,
          );
          if (parts.length > 1) return parts;
        }
      }
      return [unwrappedItem];
    });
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
      return splitParts.length > 1
        ? splitParts.filter((s) => s.length > 0)
        : [rawColumns];
    }
    return [rawColumns];
  }

  return columns;
}

export function omitNullValue(val: unknown): unknown {
  return val === null ? undefined : val;
}

/**
 * Derive qualified `table` from `columns[0]` when `table` is omitted (e.g. `articles.title`).
 */
export function deriveTableFromQualifiedFtsColumns(
  effectiveTable: unknown,
  columnsVal: unknown,
): { table: unknown; columns: unknown } {
  if (
    (effectiveTable === undefined || effectiveTable === null) &&
    Array.isArray(columnsVal) &&
    columnsVal.length > 0 &&
    typeof columnsVal[0] === "string" &&
    columnsVal[0].includes(".")
  ) {
    const firstCol = columnsVal[0].trim();
    let dotParts = splitUnquotedDots(firstCol);
    const wasOuterQuoted =
      dotParts.length === 1 && stripSurroundingQuotes(firstCol) !== firstCol;
    if (wasOuterQuoted) {
      dotParts = splitUnquotedDots(stripSurroundingQuotes(firstCol).trim());
    }
    if (
      dotParts.length >= 2 &&
      dotParts.every((p) => p !== undefined && p !== "")
    ) {
      const nextTable = dotParts.slice(0, -1).join(".");
      const nextColumns =
        wasOuterQuoted && columnsVal.length === 1
          ? [dotParts[dotParts.length - 1]]
          : columnsVal;
      return { table: nextTable, columns: nextColumns };
    }
  }
  return { table: effectiveTable, columns: columnsVal };
}

/** Preprocess `sqlite_fts_search` input before strict post-preprocess validation. */
export function preprocessFtsSearchInput(rawVal: unknown): unknown {
  if (hasNonPlainObjectValue(rawVal)) {
    return INVALID_FTS_SEARCH_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapTextTupleOrMapParams(rawVal, "ftsSearch");
  if (hasNonPlainObjectValue(unwrapped)) {
    return INVALID_FTS_SEARCH_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_SEARCH_SNAKE_TO_CAMEL,
  );

  let effectiveTable = resolveFtsTableAliasValue(normalized);
  const schemaVal = resolveFtsSchemaAliasValue(normalized);
  const queryVal = pickFtsAlias(
    unwrapSingleScalar(normalized["query"]),
    unwrapSingleScalar(normalized["search"]),
    unwrapSingleScalar(normalized["searchTerm"]),
    unwrapSingleScalar(normalized["term"]),
    unwrapSingleScalar(normalized["q"]),
    unwrapSingleScalar(normalized["text"]),
    unwrapSingleScalar(normalized["match"]),
  );

  const rawColumns = pickFtsAlias(
    normalized["columns"],
    normalized["cols"],
    normalized["columnNames"],
    normalized["column"],
    normalized["col"],
    normalized["field"],
    normalized["fields"],
  );
  let columnsVal =
    rawColumns !== undefined && rawColumns !== null
      ? normalizeFtsColumnsInput(rawColumns)
      : undefined;

  const derived = deriveTableFromQualifiedFtsColumns(
    effectiveTable,
    columnsVal,
  );
  effectiveTable = derived.table;
  columnsVal = derived.columns;

  const cursorVal = omitNullValue(unwrapSingleScalar(normalized["cursor"]));
  const highlightVal = omitNullValue(
    pickFtsAlias(
      unwrapSingleScalar(normalized["highlight"]),
      unwrapSingleScalar(normalized["snippets"]),
      unwrapSingleScalar(normalized["includeHighlight"]),
    ),
  );
  const includeRowDataVal = omitNullValue(
    pickFtsAlias(
      unwrapSingleScalar(normalized["includeRowData"]),
      unwrapSingleScalar(normalized["includeRow"]),
      unwrapSingleScalar(normalized["returnRowData"]),
      unwrapSingleScalar(normalized["fullRow"]),
    ),
  );
  const includeFacetsVal = omitNullValue(
    pickFtsAlias(
      unwrapSingleScalar(normalized["includeFacets"]),
      unwrapSingleScalar(normalized["facets"]),
      unwrapSingleScalar(normalized["returnFacets"]),
    ),
  );
  const limitVal = omitNullValue(
    pickFtsAlias(
      unwrapSingleScalar(normalized["limit"]),
      unwrapSingleScalar(normalized["maxResults"]),
      unwrapSingleScalar(normalized["maxRows"]),
      unwrapSingleScalar(normalized["topK"]),
    ),
  );
  const offsetVal = omitNullValue(
    pickFtsAlias(
      unwrapSingleScalar(normalized["offset"]),
      unwrapSingleScalar(normalized["skip"]),
    ),
  );

  const rest = omitFtsKeys(normalized, FTS_SEARCH_CONSUMED_KEYS);

  if (effectiveTable !== undefined && effectiveTable !== null) {
    rest["table"] = effectiveTable;
  }
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined && queryVal !== null) rest["query"] = queryVal;
  if (columnsVal !== undefined) rest["columns"] = columnsVal;
  if (cursorVal !== undefined) rest["cursor"] = cursorVal;
  if (highlightVal !== undefined) rest["highlight"] = highlightVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
  if (includeFacetsVal !== undefined) rest["includeFacets"] = includeFacetsVal;
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;

  return hasNonPlainObjectValue(rest) ? INVALID_FTS_SEARCH_INPUT : rest;
}
