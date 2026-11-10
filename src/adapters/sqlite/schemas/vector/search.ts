/**
 * Vector Search Input Schema
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { resolveAliases } from "../../types.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceNumberArray,
} from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  coerceReturnColumns,
  normalizeVectorMetric,
  normalizeVectorWhereFields,
} from "./helpers-id-meta.js";
import { unwrapVectorTupleOrMapParams } from "./create-and-store.js";

const VECTOR_SEARCH_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  vectorCol: "vectorColumn",
  vector_column: "vectorColumn",
  vecCol: "vectorColumn",
  vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn",
  embedding_column: "vectorColumn",
  embeddingCol: "vectorColumn",
  embedding_col: "vectorColumn",
  vecColumn: "vectorColumn",
  vec_column: "vectorColumn",
  column: "vectorColumn",
  col: "vectorColumn",
  vector: "queryVector",
  vec: "queryVector",
  embedding: "queryVector",
  query_vector: "queryVector",
  query: "queryVector",
  distanceMetric: "metric",
  similarityMetric: "metric",
  distance_metric: "metric",
  similarity_metric: "metric",
  topK: "limit",
  top_k: "limit",
  k: "limit",
  top: "limit",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  selectColumns: "returnColumns",
  select_columns: "returnColumns",
  return_columns: "returnColumns",
  columns: "returnColumns",
  cols: "returnColumns",
  fields: "returnColumns",
  columnNames: "returnColumns",
  column_names: "returnColumns",
  select: "returnColumns",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
  min_similarity: "minSimilarity",
  similarityThreshold: "minSimilarity",
  similarity_threshold: "minSimilarity",
  threshold: "minSimilarity",
  max_distance: "maxDistance",
  distanceThreshold: "maxDistance",
  distance_threshold: "maxDistance",
  maxDist: "maxDistance",
  max_dist: "maxDistance",
  include_vector: "includeVector",
  returnVector: "includeVector",
  return_vector: "includeVector",
  withVector: "includeVector",
  with_vector: "includeVector",
};

export const VectorSearchSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(
        applyVectorTableScope(
          resolveAliases(
            unwrapVectorTupleOrMapParams(
              resolveAliases(val, VECTOR_SEARCH_ALIASES),
              "search",
              "table",
            ),
            VECTOR_SEARCH_ALIASES,
          ),
        ),
        VECTOR_SEARCH_ALIASES,
      ),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    queryVector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Query vector"),
    ),
    metric: z.preprocess(
      normalizeVectorMetric,
      z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
    ).describe("Distance metric"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(100).optional().default(10).describe("Max results"),
    ),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    minSimilarity: z.preprocess(
      coerceNumber,
      z.number().optional().describe("Minimum similarity threshold"),
    ),
    maxDistance: z.preprocess(
      coerceNumber,
      z.number().optional().describe("Maximum distance threshold"),
    ),
    returnColumns: z.preprocess(
      coerceReturnColumns,
      z
        .array(z.string())
        .optional()
        .describe("Columns to return (default: all)"),
    ),
    includeVector: z.preprocess(
      (val: unknown) => (val === null ? undefined : coerceBoolean(val)),
      z.boolean().optional().default(false).describe("Include vector in returned rows"),
    ),
  }),
);

export type VectorSearchInput = z.infer<typeof VectorSearchSchema>;
