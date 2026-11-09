/**
 * Vector Delete, Get, Count, Stats, and Dimensions Input Schemas
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { resolveAliases } from "../../types.js";
import { coerceNumber } from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  coerceDeleteIds,
  coerceGetVectorId,
  normalizeVectorWhereFields,
} from "./helpers-id-meta.js";

const VECTOR_DELETE_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  id: "ids",
  rowId: "ids",
  row_id: "ids",
  rowIds: "ids",
  row_ids: "ids",
  vectorId: "ids",
  vector_id: "ids",
  vectorIds: "ids",
  vector_ids: "ids",
  values: "ids",
};

export const VectorDeleteSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(
        applyVectorTableScope(resolveAliases(val, VECTOR_DELETE_ALIASES)),
        VECTOR_DELETE_ALIASES,
      ),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    ids: z.preprocess(
      coerceDeleteIds,
      z.array(z.union([z.string(), z.number()])).describe("IDs to delete"),
    ),
  }),
);

const VECTOR_GET_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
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
  ids: "id",
  rowId: "id",
  row_id: "id",
  rowIds: "id",
  row_ids: "id",
  vectorId: "id",
  vector_id: "id",
  vectorIds: "id",
  vector_ids: "id",
};

export const VectorGetSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(
        applyVectorTableScope(resolveAliases(val, VECTOR_GET_ALIASES)),
        VECTOR_GET_ALIASES,
      ),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("id")
        .describe("ID column name (default: 'id')"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    id: z.preprocess(
      coerceGetVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
  }),
);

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

export type VectorDeleteInput = z.infer<typeof VectorDeleteSchema>;
export type VectorGetInput = z.infer<typeof VectorGetSchema>;
export type VectorCountInput = z.infer<typeof VectorCountSchema>;
export type VectorStatsInput = z.infer<typeof VectorStatsSchema>;
export type VectorDimensionsInput = z.infer<typeof VectorDimensionsSchema>;
