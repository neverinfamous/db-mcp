/**
 * Hybrid Search Input Schema
 *
 * Uses a Dual-Schema pattern:
 * - `HybridSearchSchema`: pure top-level `.strict()` ZodObject with optional
 *   fields and no `.default(...)` so `tools/list` emits complete JSON Schema
 *   and documented aliases pass MCP SDK pre-parse without default clobbering.
 * - `HybridSearchPostPreprocessSchema` / `HybridSearchValidationSchema`:
 *   strict canonical handler validation after alias/type preprocessing.
 */

import { z } from "zod";
import {
  coerceNumber,
  coerceNumberArray,
  nullToUndefined,
} from "./search-helpers.js";
import { preprocessHybridToolInput } from "./search-advanced-hybrid-preprocess.js";
import {
  SearchColumnListOptional,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedSearchRegistrationFields,
  normalizeHybridMetric,
} from "./search-common-fields.js";

/** Backward-compatible alias preprocessor export. */
export const resolveHybridSearchAliases = preprocessHybridToolInput;

const HybridQueryVectorOptional = z.preprocess(
  coerceNumberArray,
  z.array(z.number()).min(1, "queryVector cannot be empty").optional(),
);

const HybridVectorPolymorphicOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.number())]).optional(),
);

const HybridRrfKOptional = z.preprocess(
  coerceNumber,
  z.number().min(1).optional(),
);

const HybridWeightOptional = z.preprocess(
  coerceNumber,
  z.number().min(0).optional(),
);

const HybridMetricOptional = z.preprocess(
  normalizeHybridMetric,
  z.string().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_hybrid_search`.
 */
export const HybridSearchSchema = z
  .object({
    ...SharedSearchRegistrationFields,
    query: SearchStringOptional.describe("Text search query (FTS5)"),
    searchTerm: SearchStringOptional.describe("Alias for query"),
    search_term: SearchStringOptional.describe("Alias for query"),
    search: SearchStringOptional.describe("Alias for query"),
    text: SearchStringOptional.describe("Alias for query"),
    term: SearchStringOptional.describe("Alias for query"),
    q: SearchStringOptional.describe("Alias for query"),
    vectorColumn: SearchStringOptional.describe("Vector column to search"),
    vector_column: SearchStringOptional.describe("Alias for vectorColumn"),
    vectorCol: SearchStringOptional.describe("Alias for vectorColumn"),
    vector_col: SearchStringOptional.describe("Alias for vectorColumn"),
    vecCol: SearchStringOptional.describe("Alias for vectorColumn"),
    vec_col: SearchStringOptional.describe("Alias for vectorColumn"),
    embeddingColumn: SearchStringOptional.describe("Alias for vectorColumn"),
    embedding_column: SearchStringOptional.describe("Alias for vectorColumn"),
    vecColumn: SearchStringOptional.describe("Alias for vectorColumn"),
    vec_column: SearchStringOptional.describe("Alias for vectorColumn"),
    column: SearchStringOptional.describe("Alias for vectorColumn"),
    columnName: SearchStringOptional.describe("Alias for vectorColumn"),
    column_name: SearchStringOptional.describe("Alias for vectorColumn"),
    col: SearchStringOptional.describe("Alias for vectorColumn"),
    field: SearchStringOptional.describe("Alias for vectorColumn"),
    columns: SearchColumnListOptional.describe("Alias for vectorColumn"),
    columnNames: SearchColumnListOptional.describe("Alias for vectorColumn"),
    column_names: SearchColumnListOptional.describe("Alias for vectorColumn"),
    cols: SearchColumnListOptional.describe("Alias for vectorColumn"),
    fields: SearchColumnListOptional.describe("Alias for vectorColumn"),
    queryVector: HybridQueryVectorOptional.describe(
      "Vector embedding of the query",
    ),
    query_vector: HybridQueryVectorOptional.describe("Alias for queryVector"),
    embedding: HybridQueryVectorOptional.describe("Alias for queryVector"),
    vec: HybridQueryVectorOptional.describe("Alias for queryVector"),
    vector: HybridVectorPolymorphicOptional.describe(
      "Alias for vectorColumn (column name) or queryVector (numeric vector)",
    ),
    ftsTable: SearchStringOptional.describe(
      "Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids).",
    ),
    fts_table: SearchStringOptional.describe("Alias for ftsTable"),
    fts: SearchStringOptional.describe("Alias for ftsTable"),
    ftsIndex: SearchStringOptional.describe("Alias for ftsTable"),
    fts_index: SearchStringOptional.describe("Alias for ftsTable"),
    metric: HybridMetricOptional.describe(
      "Vector similarity metric (cosine, euclidean, dot)",
    ),
    distanceMetric: HybridMetricOptional.describe("Alias for metric"),
    distance_metric: HybridMetricOptional.describe("Alias for metric"),
    similarityMetric: HybridMetricOptional.describe("Alias for metric"),
    similarity_metric: HybridMetricOptional.describe("Alias for metric"),
    rrfK: HybridRrfKOptional.describe("RRF k constant (default: 60, min: 1)"),
    rrf_k: HybridRrfKOptional.describe("Alias for rrfK"),
    k: HybridRrfKOptional.describe("Alias for rrfK"),
    ftsWeight: HybridWeightOptional.describe(
      "Weight for FTS score in RRF (default: 1.0)",
    ),
    fts_weight: HybridWeightOptional.describe("Alias for ftsWeight"),
    textWeight: HybridWeightOptional.describe("Alias for ftsWeight"),
    text_weight: HybridWeightOptional.describe("Alias for ftsWeight"),
    vectorWeight: HybridWeightOptional.describe(
      "Weight for vector score in RRF (default: 1.0)",
    ),
    vector_weight: HybridWeightOptional.describe("Alias for vectorWeight"),
    vecWeight: HybridWeightOptional.describe("Alias for vectorWeight"),
    vec_weight: HybridWeightOptional.describe("Alias for vectorWeight"),
    embeddingWeight: HybridWeightOptional.describe("Alias for vectorWeight"),
    embedding_weight: HybridWeightOptional.describe("Alias for vectorWeight"),
  })
  .strict();

/** Post-preprocess strict schema for `sqlite_hybrid_search`. */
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
      .preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100))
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

/** Full handler validation schema for `sqlite_hybrid_search`. */
export const HybridSearchValidationSchema = z.preprocess(
  preprocessHybridToolInput,
  HybridSearchPostPreprocessSchema,
);

export type HybridSearchInput = z.infer<typeof HybridSearchPostPreprocessSchema>;
