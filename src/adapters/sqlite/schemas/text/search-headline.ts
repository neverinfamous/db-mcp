/**
 * Dual-Schema Definition for `sqlite_fts_headline`.
 *
 * Separates the top-level `.strict()` registration schema (`FtsHeadlineSchema`),
 * strict Direct MCP validation (`FtsHeadlineValidationSchema`), and Code Mode
 * coercion/container validation (`FtsHeadlineCodeModeValidationSchema`) so MCP
 * JSON Schema export exposes every documented field and alias without erasure
 * while Direct MCP validates literal inputs deterministically.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_FTS_HEADLINE_INPUT,
  preprocessFtsHeadlineDirectParams,
} from "./search-headline-direct-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
} from "./search-helpers.js";
import { preprocessFtsHeadlineInput } from "./search-headline-preprocess.js";

export { INVALID_FTS_HEADLINE_INPUT, preprocessFtsHeadlineDirectParams };

const FtsHeadlineStringOptional = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);
const FtsHeadlineColumnOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const FtsHeadlineNumberOptional = z.preprocess(
  nullToUndefined,
  z.number().optional(),
);
const FtsHeadlineBooleanOptional = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/**
 * MCP Registration Schema for `sqlite_fts_headline`.
 * Pure top-level `.strict()` `ZodObject` with zero defaults or pre-parse injectors.
 */
export const FtsHeadlineSchema = z
  .object({
    table: FtsHeadlineStringOptional.describe("FTS5 virtual table name."),
    tableName: FtsHeadlineStringOptional.describe("Alias for table."),
    ftsTable: FtsHeadlineStringOptional.describe("Alias for table."),
    table_name: FtsHeadlineStringOptional.describe("Alias for table."),
    fts_table: FtsHeadlineStringOptional.describe("Alias for table."),
    name: FtsHeadlineStringOptional.describe("Alias for table."),
    tbl: FtsHeadlineStringOptional.describe("Alias for table."),
    schema: FtsHeadlineStringOptional.describe(
      "Database schema name (e.g., 'main' or 'temp').",
    ),
    database: FtsHeadlineStringOptional.describe("Alias for schema."),
    db: FtsHeadlineStringOptional.describe("Alias for schema."),
    alias: FtsHeadlineStringOptional.describe("Alias for schema."),
    query: FtsHeadlineStringOptional.describe("Full-text search query."),
    search: FtsHeadlineStringOptional.describe("Alias for query."),
    searchTerm: FtsHeadlineStringOptional.describe("Alias for query."),
    search_term: FtsHeadlineStringOptional.describe("Alias for query."),
    term: FtsHeadlineStringOptional.describe("Alias for query."),
    q: FtsHeadlineStringOptional.describe("Alias for query."),
    text: FtsHeadlineStringOptional.describe("Alias for query."),
    match: FtsHeadlineStringOptional.describe("Alias for query."),
    column: FtsHeadlineColumnOptional.describe(
      "Specific FTS column to highlight (default: column 0; supports single-element array).",
    ),
    columnName: FtsHeadlineColumnOptional.describe("Alias for column."),
    column_name: FtsHeadlineColumnOptional.describe("Alias for column."),
    col: FtsHeadlineColumnOptional.describe("Alias for column."),
    field: FtsHeadlineColumnOptional.describe("Alias for column."),
    columns: FtsHeadlineColumnOptional.describe("Alias for column."),
    columnNames: FtsHeadlineColumnOptional.describe("Alias for column."),
    column_names: FtsHeadlineColumnOptional.describe("Alias for column."),
    cols: FtsHeadlineColumnOptional.describe("Alias for column."),
    fields: FtsHeadlineColumnOptional.describe("Alias for column."),
    startSel: FtsHeadlineStringOptional.describe(
      "Start highlight marker (default: '<b>').",
    ),
    start_sel: FtsHeadlineStringOptional.describe("Alias for startSel."),
    startMarker: FtsHeadlineStringOptional.describe("Alias for startSel."),
    start_marker: FtsHeadlineStringOptional.describe("Alias for startSel."),
    openTag: FtsHeadlineStringOptional.describe("Alias for startSel."),
    open_tag: FtsHeadlineStringOptional.describe("Alias for startSel."),
    startTag: FtsHeadlineStringOptional.describe("Alias for startSel."),
    start_tag: FtsHeadlineStringOptional.describe("Alias for startSel."),
    stopSel: FtsHeadlineStringOptional.describe(
      "Stop highlight marker (default: '</b>').",
    ),
    stop_sel: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    stopMarker: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    stop_marker: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    endSel: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    end_sel: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    closeTag: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    close_tag: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    stopTag: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    stop_tag: FtsHeadlineStringOptional.describe("Alias for stopSel."),
    snippetWords: FtsHeadlineNumberOptional.describe(
      "Number of context words around match for snippet() (1-64, default: 10).",
    ),
    snippet_words: FtsHeadlineNumberOptional.describe(
      "Alias for snippetWords.",
    ),
    maxWords: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    max_words: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    maxTokens: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    max_tokens: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    words: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    tokens: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    snippetTokens: FtsHeadlineNumberOptional.describe(
      "Alias for snippetWords.",
    ),
    snippet_tokens: FtsHeadlineNumberOptional.describe(
      "Alias for snippetWords.",
    ),
    contextWords: FtsHeadlineNumberOptional.describe("Alias for snippetWords."),
    context_words: FtsHeadlineNumberOptional.describe(
      "Alias for snippetWords.",
    ),
    limit: FtsHeadlineNumberOptional.describe(
      "Maximum number of results to return (0-1000, default: 100).",
    ),
    maxResults: FtsHeadlineNumberOptional.describe("Alias for limit."),
    max_results: FtsHeadlineNumberOptional.describe("Alias for limit."),
    maxRows: FtsHeadlineNumberOptional.describe("Alias for limit."),
    max_rows: FtsHeadlineNumberOptional.describe("Alias for limit."),
    topK: FtsHeadlineNumberOptional.describe("Alias for limit."),
    top_k: FtsHeadlineNumberOptional.describe("Alias for limit."),
    offset: FtsHeadlineNumberOptional.describe(
      "Row offset for pagination (default: 0).",
    ),
    skip: FtsHeadlineNumberOptional.describe("Alias for offset."),
    includeRowData: FtsHeadlineBooleanOptional.describe(
      "Include full row column values in results (default: false).",
    ),
    include_row_data: FtsHeadlineBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    includeRow: FtsHeadlineBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    include_row: FtsHeadlineBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    returnRowData: FtsHeadlineBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    return_row_data: FtsHeadlineBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    fullRow: FtsHeadlineBooleanOptional.describe("Alias for includeRowData."),
    full_row: FtsHeadlineBooleanOptional.describe("Alias for includeRowData."),
  })
  .strict();

/** Direct MCP post-preprocess canonical schema for `sqlite_fts_headline`. */
export const FtsHeadlineDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 table name"),
    schema: z
      .string()
      .optional()
      .describe("Database schema name (e.g., 'main' or 'temp')"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    column: z
      .string()
      .refine((c) => c.trim().length > 0, "Column name cannot be empty")
      .optional()
      .describe("Specific FTS column to highlight (default: column 0)"),
    startSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("<b>")
      .describe("Start highlight marker"),
    stopSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("</b>")
      .describe("Stop highlight marker"),
    snippetWords: z
      .preprocess(
        nullToUndefined,
        z.number().int().min(1).max(64).optional().default(10),
      )
      .describe("Number of context words around match for snippet() (1-64)"),
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().nonnegative().max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return (default: 100)"),
    offset: z
      .preprocess(nullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    includeRowData: z
      .preprocess(nullToUndefined, z.boolean().optional().default(false))
      .describe("Include full row data in results"),
  })
  .strict();

/** Code Mode post-preprocess canonical schema for `sqlite_fts_headline`. */
export const FtsHeadlinePostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 table name"),
    schema: z
      .string()
      .optional()
      .describe("Database schema name (e.g., 'main' or 'temp')"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    column: z
      .string()
      .refine((c) => c.trim().length > 0, "Column name cannot be empty")
      .optional()
      .describe("Specific FTS column to highlight (default: column 0)"),
    startSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("<b>")
      .describe("Start highlight marker"),
    stopSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("</b>")
      .describe("Stop highlight marker"),
    snippetWords: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(64).optional().default(10),
      )
      .describe("Number of context words around match for snippet() (1-64)"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().nonnegative().max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return (default: 100)"),
    offset: z
      .preprocess(coerceNumber, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    includeRowData: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include full row data in results"),
  })
  .strict();

/** Direct MCP runtime validation schema (strict plain objects, literal JSON types). */
export const FtsHeadlineValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsHeadlineDirectParams,
  INVALID_FTS_HEADLINE_INPUT,
  FtsHeadlineDirectPostPreprocessSchema,
);

/** Code Mode runtime handler validation schema with preprocessing, coercion, and alias resolution. */
export const FtsHeadlineCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessFtsHeadlineInput,
    INVALID_FTS_HEADLINE_INPUT,
    FtsHeadlinePostPreprocessSchema,
  );

export type FtsHeadlineInput = z.infer<typeof FtsHeadlinePostPreprocessSchema>;
