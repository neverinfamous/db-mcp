/**
 * Dual-Schema Definition for `sqlite_fts_match_info`.
 *
 * Separates the top-level `.strict()` registration schema (`FtsMatchInfoSchema`),
 * strict Direct MCP validation (`FtsMatchInfoValidationSchema`), and Code Mode
 * coercion/container validation (`FtsMatchInfoCodeModeValidationSchema`) so MCP
 * JSON Schema export exposes every documented field and alias without erasure
 * while Direct MCP validates literal inputs deterministically.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import {
  coerceBoolean,
  coerceEnumValues,
  coerceNumber,
  coerceNumberArray,
} from "./helpers-and-outputs.js";
import {
  INVALID_FTS_MATCH_INFO_INPUT,
  preprocessFtsMatchInfoDirectParams,
} from "./match-info-direct-preprocess.js";
import { preprocessFtsMatchInfoInput } from "./match-info-preprocess.js";

export { INVALID_FTS_MATCH_INFO_INPUT, preprocessFtsMatchInfoDirectParams };

const FtsMatchInfoStringOptional = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);
const FtsMatchInfoColumnListOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const FtsMatchInfoWeightsOptional = z.preprocess(
  nullToUndefined,
  z.union([z.array(z.number()), z.string()]).optional(),
);
const FtsMatchInfoNumberOptional = z.preprocess(
  nullToUndefined,
  z.number().optional(),
);
const FtsMatchInfoBooleanOptional = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/**
 * MCP Registration Schema for `sqlite_fts_match_info`.
 * Pure top-level `.strict()` `ZodObject` with zero defaults or pre-parse injectors.
 */
export const FtsMatchInfoSchema = z
  .object({
    table: FtsMatchInfoStringOptional.describe("FTS5 virtual table name."),
    tableName: FtsMatchInfoStringOptional.describe("Alias for table."),
    ftsTable: FtsMatchInfoStringOptional.describe("Alias for table."),
    table_name: FtsMatchInfoStringOptional.describe("Alias for table."),
    fts_table: FtsMatchInfoStringOptional.describe("Alias for table."),
    name: FtsMatchInfoStringOptional.describe("Alias for table."),
    tbl: FtsMatchInfoStringOptional.describe("Alias for table."),
    schema: FtsMatchInfoStringOptional.describe(
      "Database schema name (e.g., 'main' or 'temp').",
    ),
    database: FtsMatchInfoStringOptional.describe("Alias for schema."),
    db: FtsMatchInfoStringOptional.describe("Alias for schema."),
    alias: FtsMatchInfoStringOptional.describe("Alias for schema."),
    query: FtsMatchInfoStringOptional.describe("Full-text search query."),
    search: FtsMatchInfoStringOptional.describe("Alias for query."),
    searchTerm: FtsMatchInfoStringOptional.describe("Alias for query."),
    search_term: FtsMatchInfoStringOptional.describe("Alias for query."),
    term: FtsMatchInfoStringOptional.describe("Alias for query."),
    q: FtsMatchInfoStringOptional.describe("Alias for query."),
    text: FtsMatchInfoStringOptional.describe("Alias for query."),
    match: FtsMatchInfoStringOptional.describe("Alias for query."),
    columns: FtsMatchInfoColumnListOptional.describe(
      "Specific FTS columns to restrict ranking/matching to (array or comma-separated string).",
    ),
    cols: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    columnNames: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    column_names: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    column: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    col: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    field: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    fields: FtsMatchInfoColumnListOptional.describe("Alias for columns."),
    format: FtsMatchInfoStringOptional.describe(
      "Ranking score format: 'bm25' or 'rank' (default: 'bm25').",
    ),
    scoring: FtsMatchInfoStringOptional.describe("Alias for format."),
    mode: FtsMatchInfoStringOptional.describe("Alias for format."),
    rankFormat: FtsMatchInfoStringOptional.describe("Alias for format."),
    rank_format: FtsMatchInfoStringOptional.describe("Alias for format."),
    bm25Weights: FtsMatchInfoWeightsOptional.describe(
      "Optional weights for bm25 ranking algorithm, one per column in the FTS table.",
    ),
    bm25_weights: FtsMatchInfoWeightsOptional.describe(
      "Alias for bm25Weights.",
    ),
    weights: FtsMatchInfoWeightsOptional.describe("Alias for bm25Weights."),
    columnWeights: FtsMatchInfoWeightsOptional.describe(
      "Alias for bm25Weights.",
    ),
    column_weights: FtsMatchInfoWeightsOptional.describe(
      "Alias for bm25Weights.",
    ),
    includeRowData: FtsMatchInfoBooleanOptional.describe(
      "Include full row column values in results (default: true).",
    ),
    include_row_data: FtsMatchInfoBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    includeRow: FtsMatchInfoBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    include_row: FtsMatchInfoBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    returnRowData: FtsMatchInfoBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    return_row_data: FtsMatchInfoBooleanOptional.describe(
      "Alias for includeRowData.",
    ),
    fullRow: FtsMatchInfoBooleanOptional.describe("Alias for includeRowData."),
    full_row: FtsMatchInfoBooleanOptional.describe("Alias for includeRowData."),
    limit: FtsMatchInfoNumberOptional.describe(
      "Maximum number of results to return (0-1000, default: 100).",
    ),
    maxResults: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    max_results: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    maxRows: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    max_rows: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    topK: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    top_k: FtsMatchInfoNumberOptional.describe("Alias for limit."),
    offset: FtsMatchInfoNumberOptional.describe(
      "Row offset for pagination (default: 0).",
    ),
    skip: FtsMatchInfoNumberOptional.describe("Alias for offset."),
  })
  .strict();

/** Direct MCP post-preprocess canonical schema for `sqlite_fts_match_info`. */
export const FtsMatchInfoDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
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
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    format: z
      .preprocess(
        nullToUndefined,
        z.enum(["bm25", "rank"]).optional().default("bm25"),
      )
      .describe("Ranking score format: 'bm25' or 'rank' (default: 'bm25')"),
    bm25Weights: z
      .preprocess(nullToUndefined, z.array(z.number()).optional())
      .describe(
        "Optional weights for bm25 ranking algorithm, one per column in the FTS table",
      ),
    includeRowData: z
      .preprocess(nullToUndefined, z.boolean().optional().default(true))
      .describe("Include full row data in results"),
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().nonnegative().max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return (default: 100)"),
    offset: z
      .preprocess(nullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
  })
  .strict();

/** Code Mode post-preprocess canonical schema for `sqlite_fts_match_info`. */
export const FtsMatchInfoPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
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
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    format: z
      .preprocess(
        coerceEnumValues(["bm25", "rank"]),
        z.enum(["bm25", "rank"]).optional().default("bm25"),
      )
      .describe("Ranking score format: 'bm25' or 'rank' (default: 'bm25')"),
    bm25Weights: z
      .preprocess(coerceNumberArray, z.array(z.number()).optional())
      .describe(
        "Optional weights for bm25 ranking algorithm, one per column in the FTS table",
      ),
    includeRowData: z
      .preprocess(coerceBoolean, z.boolean().optional().default(true))
      .describe("Include full row data in results"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().nonnegative().max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return (default: 100)"),
    offset: z
      .preprocess(coerceNumber, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
  })
  .strict();

/** Direct MCP runtime validation schema (strict plain objects, literal JSON types). */
export const FtsMatchInfoValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsMatchInfoDirectParams,
  INVALID_FTS_MATCH_INFO_INPUT,
  FtsMatchInfoDirectPostPreprocessSchema,
);

/** Code Mode runtime handler validation schema with preprocessing, coercion, and alias resolution. */
export const FtsMatchInfoCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessFtsMatchInfoInput,
    INVALID_FTS_MATCH_INFO_INPUT,
    FtsMatchInfoPostPreprocessSchema,
  );

export type FtsMatchInfoInput = z.infer<
  typeof FtsMatchInfoPostPreprocessSchema
>;
