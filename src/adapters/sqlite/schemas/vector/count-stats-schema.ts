/**
 * Vector Count and Stats Dual Schemas (Part 4)
 * Splits pure registration schemas (`tools/list`, `.strict()`, zero defaults,
 * zero top-level preprocess) from runtime validation schemas (`*ValidationSchema`).
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { OptionalWhereConditionsSchema } from "../where.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { coerceNumber } from "./helpers-coercion.js";
import { INVALID_VECTOR_INPUT } from "./helpers-strict.js";
import {
  NullableOptionalString,
  preprocessStrictVectorWhereParams,
  VectorConditionsFieldSchema,
  VectorWhereFieldSchema,
} from "./helpers-where.js";

export const VECTOR_COUNT_ALIASES: Record<string, string> = {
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
  dim: "dimensions",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

const COUNT_ALLOWED_BINARY_KEYS = new Set([
  "dimensions",
  "dims",
  "dimension",
  "dim",
]);

const NullableOptionalDimensions = z.preprocess(
  coerceNumber,
  z.number().int().min(1).optional(),
);

/**
 * Pure registration schema for `sqlite_vector_count` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorCountSchema = z
  .object({
    table: z
      .string()
      .optional()
      .describe(
        "Name of the vector table (required unless provided via an alias)",
      ),
    tableName: z.string().optional().describe("Alias for table"),
    table_name: z.string().optional().describe("Alias for table"),
    name: z.string().optional().describe("Alias for table"),
    tbl: z.string().optional().describe("Alias for table"),
    schema: NullableOptionalString.describe(
      "Database schema name (default: 'main', or 'temp'/attached alias)",
    ),
    database: NullableOptionalString.describe("Alias for schema"),
    db: NullableOptionalString.describe("Alias for schema"),
    alias: NullableOptionalString.describe("Alias for schema"),
    vectorColumn: NullableOptionalString.describe(
      "Vector column name (required if filtering by dimensions and table lacks a dimensions column)",
    ),
    vectorCol: NullableOptionalString.describe("Alias for vectorColumn"),
    vector_column: NullableOptionalString.describe("Alias for vectorColumn"),
    vecCol: NullableOptionalString.describe("Alias for vectorColumn"),
    vec_col: NullableOptionalString.describe("Alias for vectorColumn"),
    embeddingColumn: NullableOptionalString.describe("Alias for vectorColumn"),
    embedding_column: NullableOptionalString.describe("Alias for vectorColumn"),
    embeddingCol: NullableOptionalString.describe("Alias for vectorColumn"),
    embedding_col: NullableOptionalString.describe("Alias for vectorColumn"),
    vecColumn: NullableOptionalString.describe("Alias for vectorColumn"),
    vec_column: NullableOptionalString.describe("Alias for vectorColumn"),
    column: NullableOptionalString.describe("Alias for vectorColumn"),
    col: NullableOptionalString.describe("Alias for vectorColumn"),
    dimensions: NullableOptionalDimensions.describe(
      "Filter by dimension count (positive integer)",
    ),
    dims: NullableOptionalDimensions.describe("Alias for dimensions"),
    dimension: NullableOptionalDimensions.describe("Alias for dimensions"),
    dim: NullableOptionalDimensions.describe("Alias for dimensions"),
    conditions: VectorConditionsFieldSchema.describe(
      "Optional WHERE conditions array, equality filter map, or JSON string",
    ),
    condition: VectorConditionsFieldSchema.describe("Alias for conditions"),
    filter: VectorConditionsFieldSchema.describe("Alias for conditions"),
    whereClause: NullableOptionalString.describe(
      "Deprecated: Raw SQL WHERE clause (use conditions instead)",
    ),
    where_clause: NullableOptionalString.describe("Alias for whereClause"),
    where: VectorWhereFieldSchema.describe(
      "Alias for whereClause (or condition object/array)",
    ),
  })
  .strict();

export const VectorCountPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      nullToUndefined,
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
    whereClause: z.preprocess(
      nullToUndefined,
      z.string().optional().describe("Deprecated: Use conditions instead"),
    ),
  })
  .strict();

function createVectorCountValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorCountPostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorWhereParams(val, {
        aliasMap: VECTOR_COUNT_ALIASES,
        methodName: "count",
        allowedBinaryKeys: COUNT_ALLOWED_BINARY_KEYS,
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorCountPostPreprocessSchema,
  );
}

export const VectorCountValidationSchema =
  createVectorCountValidationSchema(true);

export const VectorCountDirectValidationSchema =
  createVectorCountValidationSchema(false);

export const VECTOR_STATS_ALIASES: Record<string, string> = {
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

// [INVARIANT] Stats parameters have no vector/BLOB inputs; reject TypedArrays/Buffers on every field.
const STATS_ALLOWED_BINARY_KEYS = new Set<string>();

const NullableOptionalSampleSize = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(100000).optional(),
);

/**
 * Pure registration schema for `sqlite_vector_stats` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` and no `.default()`.
 */
export const VectorStatsSchema = z
  .object({
    table: z
      .string()
      .optional()
      .describe(
        "Name of the vector table (required unless provided via an alias)",
      ),
    tableName: z.string().optional().describe("Alias for table"),
    table_name: z.string().optional().describe("Alias for table"),
    name: z.string().optional().describe("Alias for table"),
    tbl: z.string().optional().describe("Alias for table"),
    schema: NullableOptionalString.describe(
      "Database schema name (default: 'main', or 'temp'/attached alias)",
    ),
    database: NullableOptionalString.describe("Alias for schema"),
    db: NullableOptionalString.describe("Alias for schema"),
    alias: NullableOptionalString.describe("Alias for schema"),
    vectorColumn: NullableOptionalString.describe(
      "Name of the vector column (default: 'vector')",
    ),
    vectorCol: NullableOptionalString.describe("Alias for vectorColumn"),
    vector_column: NullableOptionalString.describe("Alias for vectorColumn"),
    vecCol: NullableOptionalString.describe("Alias for vectorColumn"),
    vec_col: NullableOptionalString.describe("Alias for vectorColumn"),
    embeddingColumn: NullableOptionalString.describe("Alias for vectorColumn"),
    embedding_column: NullableOptionalString.describe("Alias for vectorColumn"),
    embeddingCol: NullableOptionalString.describe("Alias for vectorColumn"),
    embedding_col: NullableOptionalString.describe("Alias for vectorColumn"),
    vecColumn: NullableOptionalString.describe("Alias for vectorColumn"),
    vec_column: NullableOptionalString.describe("Alias for vectorColumn"),
    column: NullableOptionalString.describe("Alias for vectorColumn"),
    col: NullableOptionalString.describe("Alias for vectorColumn"),
    sampleSize: NullableOptionalSampleSize.describe(
      "Sample size for stats calculation (1-100000, default: 100)",
    ),
    sample: NullableOptionalSampleSize.describe("Alias for sampleSize"),
    sample_size: NullableOptionalSampleSize.describe("Alias for sampleSize"),
    limit: NullableOptionalSampleSize.describe("Alias for sampleSize"),
    maxRows: NullableOptionalSampleSize.describe("Alias for sampleSize"),
    max_rows: NullableOptionalSampleSize.describe("Alias for sampleSize"),
    conditions: VectorConditionsFieldSchema.describe(
      "Optional WHERE conditions array, equality filter map, or JSON string",
    ),
    condition: VectorConditionsFieldSchema.describe("Alias for conditions"),
    filter: VectorConditionsFieldSchema.describe("Alias for conditions"),
    whereClause: NullableOptionalString.describe(
      "Deprecated: Raw SQL WHERE clause (use conditions instead)",
    ),
    where_clause: NullableOptionalString.describe("Alias for whereClause"),
    where: VectorWhereFieldSchema.describe(
      "Alias for whereClause (or condition object/array)",
    ),
  })
  .strict();

export const VectorStatsPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      nullToUndefined,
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
    whereClause: z.preprocess(
      nullToUndefined,
      z.string().optional().describe("Deprecated: Use conditions instead"),
    ),
  })
  .strict();

function createVectorStatsValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorStatsPostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorWhereParams(val, {
        aliasMap: VECTOR_STATS_ALIASES,
        methodName: "stats",
        allowedBinaryKeys: STATS_ALLOWED_BINARY_KEYS,
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorStatsPostPreprocessSchema,
  );
}

export const VectorStatsValidationSchema =
  createVectorStatsValidationSchema(true);

export const VectorStatsDirectValidationSchema =
  createVectorStatsValidationSchema(false);

export type VectorCountInput = z.infer<typeof VectorCountPostPreprocessSchema>;
export type VectorStatsInput = z.infer<typeof VectorStatsPostPreprocessSchema>;
