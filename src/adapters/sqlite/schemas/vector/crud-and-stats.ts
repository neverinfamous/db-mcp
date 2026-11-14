/**
 * Vector Count, Stats, and Dimensions Input Schemas
 * (Get and Delete schemas re-exported from `./get-delete-schema.js`)
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { resolveAliases } from "../../types.js";
import { coerceNumber } from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  normalizeVectorWhereFields,
} from "./helpers-id-meta.js";

export * from "./get-delete-schema.js";

const VECTOR_COUNT_ALIASES: Record<string, string> = {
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
  dims: "dimensions",
  dimension: "dimensions",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

export const VectorCountSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(
        applyVectorTableScope(resolveAliases(val, VECTOR_COUNT_ALIASES)),
        VECTOR_COUNT_ALIASES,
      ),
    ),
  z.object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .describe(
          "Vector column name (required if filtering by dimensions and table lacks a dimensions column)",
        ),
    ),
    dimensions: z.preprocess(
      coerceNumber,
      z.number().int().min(1).optional().describe("Filter by dimension count"),
    ),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  }),
);

const VECTOR_STATS_ALIASES: Record<string, string> = {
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
  sample: "sampleSize",
  sample_size: "sampleSize",
  limit: "sampleSize",
  maxRows: "sampleSize",
  max_rows: "sampleSize",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

export const VectorStatsSchema = z.preprocess(
  (val) =>
    normalizeVectorWhereFields(
      resolveAliases(
        applyVectorTableScope(resolveAliases(val, VECTOR_STATS_ALIASES)),
        VECTOR_STATS_ALIASES,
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
    sampleSize: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(100000).optional().default(100),
      )
      .describe("Sample size for stats calculation"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  }),
);

const VECTOR_DIMENSIONS_ALIASES: Record<string, string> = {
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
};

export const VectorDimensionsSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(
        applyVectorTableScope(resolveAliases(val, VECTOR_DIMENSIONS_ALIASES)),
        VECTOR_DIMENSIONS_ALIASES,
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
  }),
);

export type VectorCountInput = z.infer<typeof VectorCountSchema>;
export type VectorStatsInput = z.infer<typeof VectorStatsSchema>;
export type VectorDimensionsInput = z.infer<typeof VectorDimensionsSchema>;
