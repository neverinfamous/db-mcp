/**
 * Hybrid Search Input Schema
 *
 * Implements the Dual-Schema pattern:
 * - `HybridSearchSchema`: pure top-level `.strict()` ZodObject with optional
 *   fields, no `.default(...)`, no domain bounds, and no Code Mode coercions so
 *   `tools/list` emits complete JSON Schema and Direct MCP rejects mismatched
 *   JSON types cleanly.
 * - `HybridSearchValidationSchema` (`buildValidatedPreprocessSchema(preprocessHybridDirectParams, ...)`):
 *   Direct MCP handler validation without Code Mode coercions or heuristics.
 * - `HybridSearchCodeModeValidationSchema` (`buildValidatedPreprocessSchema(preprocessHybridToolInput, ...)`):
 *   Code Mode handler validation after alias/container normalization.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  regexDirectNullToUndefined,
} from "./regex.js";
import {
  INVALID_ADVANCED_HYBRID_INPUT,
  extractDirectHybridDottedContext,
  preprocessHybridDirectParams,
} from "./search-advanced-hybrid-direct-preprocess.js";
import {
  coerceNumber,
  coerceNumberArray,
  nullToUndefined,
} from "./search-helpers.js";
import { preprocessHybridToolInput } from "./search-advanced-hybrid-preprocess.js";
import {
  DirectSearchConditionsPostOptional,
  DirectSearchWhereClausePostField,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedDirectSearchRegistrationFields,
  normalizeHybridMetric,
  normalizeHybridMetricDirect,
} from "./search-common-fields.js";

export { extractDirectHybridDottedContext, preprocessHybridDirectParams };

/** Backward-compatible Code Mode alias preprocessor export. */
export const resolveHybridSearchAliases = preprocessHybridToolInput;

const DirectRegNumberArrayOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.array(z.number()).optional(),
);

const DirectRegVectorPolymorphicOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.union([z.string(), z.array(z.number())]).optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_hybrid_search`.
 */
export const HybridSearchSchema = z
  .object({
    ...SharedDirectSearchRegistrationFields,
    query: DirectRegStringOptional.describe("Text search query (FTS5)"),
    searchTerm: DirectRegStringOptional.describe("Alias for query"),
    search_term: DirectRegStringOptional.describe("Alias for query"),
    search: DirectRegStringOptional.describe("Alias for query"),
    text: DirectRegStringOptional.describe("Alias for query"),
    term: DirectRegStringOptional.describe("Alias for query"),
    q: DirectRegStringOptional.describe("Alias for query"),
    vectorColumn: DirectRegStringOptional.describe("Vector column to search"),
    vector_column: DirectRegStringOptional.describe("Alias for vectorColumn"),
    vectorCol: DirectRegStringOptional.describe("Alias for vectorColumn"),
    vector_col: DirectRegStringOptional.describe("Alias for vectorColumn"),
    vecCol: DirectRegStringOptional.describe("Alias for vectorColumn"),
    vec_col: DirectRegStringOptional.describe("Alias for vectorColumn"),
    embeddingColumn: DirectRegStringOptional.describe(
      "Alias for vectorColumn",
    ),
    embedding_column: DirectRegStringOptional.describe(
      "Alias for vectorColumn",
    ),
    vecColumn: DirectRegStringOptional.describe("Alias for vectorColumn"),
    vec_column: DirectRegStringOptional.describe("Alias for vectorColumn"),
    column: DirectRegStringOptional.describe("Alias for vectorColumn"),
    columnName: DirectRegStringOptional.describe("Alias for vectorColumn"),
    column_name: DirectRegStringOptional.describe("Alias for vectorColumn"),
    col: DirectRegStringOptional.describe("Alias for vectorColumn"),
    field: DirectRegStringOptional.describe("Alias for vectorColumn"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for vectorColumn"),
    columnNames: DirectRegStringOrArrayOptional.describe(
      "Alias for vectorColumn",
    ),
    column_names: DirectRegStringOrArrayOptional.describe(
      "Alias for vectorColumn",
    ),
    cols: DirectRegStringOrArrayOptional.describe("Alias for vectorColumn"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for vectorColumn"),
    queryVector: DirectRegNumberArrayOptional.describe(
      "Vector embedding of the query",
    ),
    query_vector: DirectRegNumberArrayOptional.describe(
      "Alias for queryVector",
    ),
    embedding: DirectRegNumberArrayOptional.describe("Alias for queryVector"),
    vec: DirectRegNumberArrayOptional.describe("Alias for queryVector"),
    vector: DirectRegVectorPolymorphicOptional.describe(
      "Alias for vectorColumn (column name) or queryVector (numeric vector)",
    ),
    ftsTable: DirectRegStringOptional.describe(
      "Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids).",
    ),
    fts_table: DirectRegStringOptional.describe("Alias for ftsTable"),
    fts: DirectRegStringOptional.describe("Alias for ftsTable"),
    ftsIndex: DirectRegStringOptional.describe("Alias for ftsTable"),
    fts_index: DirectRegStringOptional.describe("Alias for ftsTable"),
    metric: DirectRegStringOptional.describe(
      "Vector similarity metric (cosine, euclidean, dot)",
    ),
    distanceMetric: DirectRegStringOptional.describe("Alias for metric"),
    distance_metric: DirectRegStringOptional.describe("Alias for metric"),
    similarityMetric: DirectRegStringOptional.describe("Alias for metric"),
    similarity_metric: DirectRegStringOptional.describe("Alias for metric"),
    rrfK: DirectRegNumberOptional.describe(
      "RRF k constant (default: 60, min: 1)",
    ),
    rrf_k: DirectRegNumberOptional.describe("Alias for rrfK"),
    k: DirectRegNumberOptional.describe("Alias for rrfK"),
    ftsWeight: DirectRegNumberOptional.describe(
      "Weight for FTS score in RRF (default: 1.0)",
    ),
    fts_weight: DirectRegNumberOptional.describe("Alias for ftsWeight"),
    textWeight: DirectRegNumberOptional.describe("Alias for ftsWeight"),
    text_weight: DirectRegNumberOptional.describe("Alias for ftsWeight"),
    vectorWeight: DirectRegNumberOptional.describe(
      "Weight for vector score in RRF (default: 1.0)",
    ),
    vector_weight: DirectRegNumberOptional.describe("Alias for vectorWeight"),
    vecWeight: DirectRegNumberOptional.describe("Alias for vectorWeight"),
    vec_weight: DirectRegNumberOptional.describe("Alias for vectorWeight"),
    embeddingWeight: DirectRegNumberOptional.describe(
      "Alias for vectorWeight",
    ),
    embedding_weight: DirectRegNumberOptional.describe(
      "Alias for vectorWeight",
    ),
  })
  .strict();

/** Direct MCP post-preprocess strict schema for `sqlite_hybrid_search`. */
export const HybridSearchDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectRegStringOptional.describe("Optional database schema alias"),
    query: z
      .preprocess(
        regexDirectNullToUndefined,
        z.string().max(1000, "Query is too long").optional().default(""),
      )
      .describe("Text search query (FTS5)"),
    vectorColumn: z
      .preprocess(
        regexDirectNullToUndefined,
        z
          .string()
          .min(1, "Vector column name is required")
          .refine((c) => c.trim().length > 0, {
            message: "Vector column name cannot be empty",
          })
          .optional(),
      )
      .describe("Vector column to search"),
    queryVector: z.preprocess(
      regexDirectNullToUndefined,
      z
        .array(z.number())
        .min(1, "queryVector cannot be empty")
        .optional()
        .describe("Vector embedding of the query"),
    ),
    limit: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return"),
    offset: z
      .preprocess(regexDirectNullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    rrfK: z.preprocess(
      regexDirectNullToUndefined,
      z.number().min(1).optional().default(60).describe("RRF k constant"),
    ),
    metric: z.preprocess(
      normalizeHybridMetricDirect,
      z
        .string()
        .optional()
        .default("cosine")
        .describe("Vector similarity metric"),
    ),
    ftsTable: z
      .preprocess(
        regexDirectNullToUndefined,
        z
          .string()
          .min(1, "FTS table name cannot be empty")
          .refine((t) => t.trim().length > 0, {
            message: "FTS table name cannot be empty",
          })
          .optional(),
      )
      .describe(
        "Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids).",
      ),
    ftsWeight: z.preprocess(
      regexDirectNullToUndefined,
      z
        .number()
        .min(0)
        .optional()
        .default(1.0)
        .describe("Weight for FTS score in RRF (default: 1.0)"),
    ),
    vectorWeight: z.preprocess(
      regexDirectNullToUndefined,
      z
        .number()
        .min(0)
        .optional()
        .default(1.0)
        .describe("Weight for vector score in RRF (default: 1.0)"),
    ),
    conditions: DirectSearchConditionsPostOptional.describe(
      "Optional WHERE conditions",
    ),
    whereClause: DirectSearchWhereClausePostField,
  })
  .strict();

/** Code Mode post-preprocess strict schema for `sqlite_hybrid_search`. */
export const HybridSearchPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: SearchStringOptional.describe("Optional database schema alias"),
    query: z
      .preprocess(
        nullToUndefined,
        z.string().max(1000, "Query is too long").optional().default(""),
      )
      .describe("Text search query (FTS5)"),
    vectorColumn: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .min(1, "Vector column name is required")
          .refine((c) => c.trim().length > 0, {
            message: "Vector column name cannot be empty",
          })
          .optional(),
      )
      .describe("Vector column to search"),
    queryVector: z.preprocess(
      coerceNumberArray,
      z
        .array(z.number())
        .min(1, "queryVector cannot be empty")
        .optional()
        .describe("Vector embedding of the query"),
    ),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return"),
    offset: SearchOffsetOptional.describe("Offset for pagination"),
    rrfK: z.preprocess(
      coerceNumber,
      z.number().min(1).optional().default(60).describe("RRF k constant"),
    ),
    metric: z.preprocess(
      normalizeHybridMetric,
      z
        .string()
        .optional()
        .default("cosine")
        .describe("Vector similarity metric"),
    ),
    ftsTable: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .min(1, "FTS table name cannot be empty")
          .refine((t) => t.trim().length > 0, {
            message: "FTS table name cannot be empty",
          })
          .optional(),
      )
      .describe(
        "Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids).",
      ),
    ftsWeight: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(0)
        .optional()
        .default(1.0)
        .describe("Weight for FTS score in RRF (default: 1.0)"),
    ),
    vectorWeight: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(0)
        .optional()
        .default(1.0)
        .describe("Weight for vector score in RRF (default: 1.0)"),
    ),
    conditions: SearchConditionsOptional.describe("Optional WHERE conditions"),
    whereClause: SearchWhereClausePostField,
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_hybrid_search`. */
export const HybridSearchValidationSchema = buildValidatedPreprocessSchema(
  preprocessHybridDirectParams,
  INVALID_ADVANCED_HYBRID_INPUT,
  HybridSearchDirectPostPreprocessSchema,
);

/** Code Mode handler validation schema for `sqlite_hybrid_search`. */
export const HybridSearchCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessHybridToolInput,
    INVALID_ADVANCED_HYBRID_INPUT,
    HybridSearchPostPreprocessSchema,
  );

export type HybridSearchInput = z.infer<
  typeof HybridSearchPostPreprocessSchema
>;
