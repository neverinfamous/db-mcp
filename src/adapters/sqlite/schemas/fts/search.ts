/**
 * Dual-Schema Definition for `sqlite_fts_search`.
 *
 * Separates the top-level `.strict()` registration schema (`FtsSearchSchema`)
 * from preprocessing and strict post-preprocess validation (`FtsSearchValidationSchema`)
 * so MCP JSON Schema export exposes every documented field and alias without erasure.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import {
  INVALID_FTS_SEARCH_INPUT,
  preprocessFtsSearchDirectParams,
} from "./direct-preprocess.js";
import { coerceBoolean, coerceNumber } from "./helpers-and-outputs.js";
import { preprocessFtsSearchInput } from "./search-preprocess.js";

const FtsStringOptional = z.preprocess(nullToUndefined, z.string().optional());
const FtsColumnListOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const FtsNumberOptional = z.preprocess(nullToUndefined, z.number().optional());
const FtsBooleanOptional = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/**
 * MCP Registration Schema for `sqlite_fts_search`.
 * Pure top-level `.strict()` `ZodObject` with zero defaults or pre-parse injectors.
 */
export const FtsSearchSchema = z
  .object({
    table: FtsStringOptional.describe("FTS5 virtual table name to search."),
    tableName: FtsStringOptional.describe("Alias for table."),
    ftsTable: FtsStringOptional.describe("Alias for table."),
    table_name: FtsStringOptional.describe("Alias for table."),
    fts_table: FtsStringOptional.describe("Alias for table."),
    name: FtsStringOptional.describe("Alias for table."),
    tbl: FtsStringOptional.describe("Alias for table."),
    schema: FtsStringOptional.describe("Database schema name (default: 'main')."),
    database: FtsStringOptional.describe("Alias for schema."),
    db: FtsStringOptional.describe("Alias for schema."),
    alias: FtsStringOptional.describe("Alias for schema."),
    query: FtsStringOptional.describe(
      "Full-text search query (supports FTS5 syntax: AND, OR, NOT, phrases, prefix*, column:term).",
    ),
    search: FtsStringOptional.describe("Alias for query."),
    searchTerm: FtsStringOptional.describe("Alias for query."),
    search_term: FtsStringOptional.describe("Alias for query."),
    term: FtsStringOptional.describe("Alias for query."),
    q: FtsStringOptional.describe("Alias for query."),
    text: FtsStringOptional.describe("Alias for query."),
    match: FtsStringOptional.describe("Alias for query."),
    columns: FtsColumnListOptional.describe(
      "Specific FTS columns to restrict the search to (array or comma-separated string).",
    ),
    cols: FtsColumnListOptional.describe("Alias for columns."),
    columnNames: FtsColumnListOptional.describe("Alias for columns."),
    column_names: FtsColumnListOptional.describe("Alias for columns."),
    column: FtsColumnListOptional.describe("Alias for columns."),
    col: FtsColumnListOptional.describe("Alias for columns."),
    field: FtsColumnListOptional.describe("Alias for columns."),
    fields: FtsColumnListOptional.describe("Alias for columns."),
    limit: FtsNumberOptional.describe(
      "Maximum number of results to return (0-1000, default: 100).",
    ),
    maxResults: FtsNumberOptional.describe("Alias for limit."),
    max_results: FtsNumberOptional.describe("Alias for limit."),
    maxRows: FtsNumberOptional.describe("Alias for limit."),
    max_rows: FtsNumberOptional.describe("Alias for limit."),
    topK: FtsNumberOptional.describe("Alias for limit."),
    top_k: FtsNumberOptional.describe("Alias for limit."),
    offset: FtsNumberOptional.describe(
      "Row offset for pagination (alternative to cursor).",
    ),
    skip: FtsNumberOptional.describe("Alias for offset."),
    cursor: FtsStringOptional.describe(
      "Opaque cursor returned by a previous search for pagination.",
    ),
    highlight: FtsBooleanOptional.describe(
      "Include highlighted snippet tags using <b>...</b> (default: false).",
    ),
    snippets: FtsBooleanOptional.describe("Alias for highlight."),
    includeHighlight: FtsBooleanOptional.describe("Alias for highlight."),
    include_highlight: FtsBooleanOptional.describe("Alias for highlight."),
    includeRowData: FtsBooleanOptional.describe(
      "Include full row column values in search results (default: true).",
    ),
    include_row_data: FtsBooleanOptional.describe("Alias for includeRowData."),
    includeRow: FtsBooleanOptional.describe("Alias for includeRowData."),
    include_row: FtsBooleanOptional.describe("Alias for includeRowData."),
    returnRowData: FtsBooleanOptional.describe("Alias for includeRowData."),
    return_row_data: FtsBooleanOptional.describe("Alias for includeRowData."),
    fullRow: FtsBooleanOptional.describe("Alias for includeRowData."),
    full_row: FtsBooleanOptional.describe("Alias for includeRowData."),
    includeFacets: FtsBooleanOptional.describe(
      "Return match count breakdown per column (default: false).",
    ),
    include_facets: FtsBooleanOptional.describe("Alias for includeFacets."),
    facets: FtsBooleanOptional.describe("Alias for includeFacets."),
    returnFacets: FtsBooleanOptional.describe("Alias for includeFacets."),
    return_facets: FtsBooleanOptional.describe("Alias for includeFacets."),
  })
  .strict();

/** Direct MCP post-preprocess canonical schema for `sqlite_fts_search`. */
export const FtsSearchDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 virtual table name."),
    schema: z.string().optional().describe("Database schema name."),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query."),
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search."),
    limit: z.preprocess(
      nullToUndefined,
      z
        .number()
        .int()
        .nonnegative()
        .max(1000)
        .optional()
        .default(100)
        .describe("Maximum results (default: 100)"),
    ),
    offset: z.preprocess(
      nullToUndefined,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination (alternative to cursor)"),
    ),
    highlight: z.preprocess(
      nullToUndefined,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include highlighted snippets"),
    ),
    includeRowData: z.preprocess(
      nullToUndefined,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results"),
    ),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    includeFacets: z.preprocess(
      nullToUndefined,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return match counts per column (distribution by matched column)",
        ),
    ),
  })
  .strict();

/** Code Mode post-preprocess canonical schema for `sqlite_fts_search`. */
export const FtsSearchPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 virtual table name."),
    schema: z.string().optional().describe("Database schema name."),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query."),
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search."),
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .nonnegative()
        .max(1000)
        .optional()
        .default(100)
        .describe("Maximum results (default: 100)"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination (alternative to cursor)"),
    ),
    highlight: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include highlighted snippets"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results"),
    ),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return match counts per column (distribution by matched column)",
        ),
    ),
  })
  .strict();

/** Direct MCP runtime validation schema (strict plain objects, literal JSON types). */
export const FtsSearchValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsSearchDirectParams,
  INVALID_FTS_SEARCH_INPUT,
  FtsSearchDirectPostPreprocessSchema,
);

/** Code Mode runtime validation schema with preprocessing, coercion, and alias resolution. */
export const FtsSearchCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsSearchInput,
  INVALID_FTS_SEARCH_INPUT,
  FtsSearchPostPreprocessSchema,
);

export type FtsSearchInput = z.infer<typeof FtsSearchPostPreprocessSchema>;
