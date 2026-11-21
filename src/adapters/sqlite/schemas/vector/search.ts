/**
 * Vector Search Input Schemas (Dual-Schema Architecture)
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { OptionalWhereConditionsSchema, WhereConditionSchema } from "../where.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceNumberArray,
} from "./helpers-coercion.js";
import {
  coerceReturnColumns,
  normalizeVectorMetric,
} from "./helpers-id-meta.js";
import {
  INVALID_VECTOR_INPUT,
  VECTOR_BINARY_VALUE_KEYS,
} from "./helpers-strict.js";
import { preprocessStrictVectorWhereParams } from "./helpers-where.js";

export const VECTOR_SEARCH_ALIASES: Record<string, string> = {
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

const SEARCH_ALLOWED_BINARY_KEYS: ReadonlySet<string> = new Set([
  ...VECTOR_BINARY_VALUE_KEYS,
  "query_vector",
]);

const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

const SearchVectorFieldSchema = z.union([
  z.array(z.number()).min(1),
  z.string(),
]);

const NullableOptionalMetric = z.preprocess(
  normalizeVectorMetric,
  z.enum(["cosine", "euclidean", "dot"]).optional(),
);

const NullableOptionalLimit = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(100).optional(),
);

const NullableOptionalNumber = z.preprocess(
  coerceNumber,
  z.number().optional(),
);

const SearchConditionsFieldSchema = z.preprocess(
  nullToUndefined,
  z
    .union([
      z.array(WhereConditionSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

const SearchWhereFieldSchema = z.preprocess(
  nullToUndefined,
  z
    .union([
      z.string(),
      z.record(z.string(), z.unknown()),
      z.array(WhereConditionSchema),
    ])
    .optional(),
);

const SearchReturnColumnsFieldSchema = z.preprocess(
  nullToUndefined,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const NullableOptionalBoolean = z.preprocess(
  (val: unknown) => (val === null ? undefined : coerceBoolean(val)),
  z.boolean().optional(),
);

/**
 * Pure registration schema for `sqlite_vector_search` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorSearchSchema = z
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
    queryVector: SearchVectorFieldSchema.optional().describe(
      "Query vector as non-empty array of numbers or JSON/CSV string (required unless provided via an alias)",
    ),
    vector: SearchVectorFieldSchema.optional().describe("Alias for queryVector"),
    vec: SearchVectorFieldSchema.optional().describe("Alias for queryVector"),
    embedding: SearchVectorFieldSchema.optional().describe(
      "Alias for queryVector",
    ),
    query_vector: SearchVectorFieldSchema.optional().describe(
      "Alias for queryVector",
    ),
    query: SearchVectorFieldSchema.optional().describe("Alias for queryVector"),
    metric: NullableOptionalMetric.describe(
      "Similarity/distance metric: cosine (default), euclidean, or dot",
    ),
    distanceMetric: NullableOptionalMetric.describe("Alias for metric"),
    similarityMetric: NullableOptionalMetric.describe("Alias for metric"),
    distance_metric: NullableOptionalMetric.describe("Alias for metric"),
    similarity_metric: NullableOptionalMetric.describe("Alias for metric"),
    limit: NullableOptionalLimit.describe(
      "Maximum number of results to return (1-100, default: 10)",
    ),
    topK: NullableOptionalLimit.describe("Alias for limit"),
    top_k: NullableOptionalLimit.describe("Alias for limit"),
    k: NullableOptionalLimit.describe("Alias for limit"),
    top: NullableOptionalLimit.describe("Alias for limit"),
    maxResults: NullableOptionalLimit.describe("Alias for limit"),
    max_results: NullableOptionalLimit.describe("Alias for limit"),
    maxRows: NullableOptionalLimit.describe("Alias for limit"),
    max_rows: NullableOptionalLimit.describe("Alias for limit"),
    conditions: SearchConditionsFieldSchema.describe(
      "Optional WHERE filter conditions (structured condition list, column-value map, or SQL/JSON string)",
    ),
    condition: SearchConditionsFieldSchema.describe("Alias for conditions"),
    filter: SearchConditionsFieldSchema.describe("Alias for conditions"),
    whereClause: NullableOptionalString.describe(
      "Deprecated: SQL WHERE filter expression (prefer structured conditions)",
    ),
    where_clause: NullableOptionalString.describe("Alias for whereClause"),
    where: SearchWhereFieldSchema.describe(
      "Alias for whereClause or conditions",
    ),
    minSimilarity: NullableOptionalNumber.describe(
      "Minimum similarity score threshold",
    ),
    min_similarity: NullableOptionalNumber.describe(
      "Alias for minSimilarity",
    ),
    similarityThreshold: NullableOptionalNumber.describe(
      "Alias for minSimilarity",
    ),
    similarity_threshold: NullableOptionalNumber.describe(
      "Alias for minSimilarity",
    ),
    threshold: NullableOptionalNumber.describe("Alias for minSimilarity"),
    maxDistance: NullableOptionalNumber.describe(
      "Maximum distance threshold",
    ),
    max_distance: NullableOptionalNumber.describe("Alias for maxDistance"),
    distanceThreshold: NullableOptionalNumber.describe(
      "Alias for maxDistance",
    ),
    distance_threshold: NullableOptionalNumber.describe(
      "Alias for maxDistance",
    ),
    maxDist: NullableOptionalNumber.describe("Alias for maxDistance"),
    max_dist: NullableOptionalNumber.describe("Alias for maxDistance"),
    returnColumns: SearchReturnColumnsFieldSchema.describe(
      "Columns to return in result rows (default: all non-vector columns)",
    ),
    selectColumns: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    select_columns: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    return_columns: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    columns: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    cols: SearchReturnColumnsFieldSchema.describe("Alias for returnColumns"),
    fields: SearchReturnColumnsFieldSchema.describe("Alias for returnColumns"),
    columnNames: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    column_names: SearchReturnColumnsFieldSchema.describe(
      "Alias for returnColumns",
    ),
    select: SearchReturnColumnsFieldSchema.describe("Alias for returnColumns"),
    includeVector: NullableOptionalBoolean.describe(
      "Include stored vector in returned rows (default: false)",
    ),
    include_vector: NullableOptionalBoolean.describe(
      "Alias for includeVector",
    ),
    returnVector: NullableOptionalBoolean.describe("Alias for includeVector"),
    return_vector: NullableOptionalBoolean.describe("Alias for includeVector"),
    withVector: NullableOptionalBoolean.describe("Alias for includeVector"),
    with_vector: NullableOptionalBoolean.describe("Alias for includeVector"),
  })
  .strict();

export const VectorSearchPostPreprocessSchema = z
  .object({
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
    metric: z
      .preprocess(
        normalizeVectorMetric,
        z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
      )
      .describe("Distance metric"),
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .default(10)
        .describe("Max results"),
    ),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z.preprocess(
      nullToUndefined,
      z.string().optional().describe("Deprecated: Use conditions instead"),
    ),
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
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include vector in returned rows"),
    ),
  })
  .strict();

function createVectorSearchValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorSearchPostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorWhereParams(val, {
        aliasMap: VECTOR_SEARCH_ALIASES,
        methodName: "search",
        allowedBinaryKeys: SEARCH_ALLOWED_BINARY_KEYS,
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorSearchPostPreprocessSchema,
  );
}

export const VectorSearchValidationSchema =
  createVectorSearchValidationSchema(true);

export const VectorSearchDirectValidationSchema =
  createVectorSearchValidationSchema(false);

export type VectorSearchInput = z.infer<
  typeof VectorSearchPostPreprocessSchema
>;
