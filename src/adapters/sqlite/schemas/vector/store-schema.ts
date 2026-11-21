/**
 * Vector Store Input Schemas (Dual-Schema Architecture)
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { coerceNumberArray } from "./helpers-coercion.js";
import { coerceVectorId, coerceVectorMetadata } from "./helpers-id-meta.js";
import {
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

export const VECTOR_STORE_ALIASES: Record<string, string> = {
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
  rowId: "id",
  row_id: "id",
  vectorId: "id",
  vector_id: "id",
  vec: "vector",
  embedding: "vector",
  meta: "metadata",
};

const StoreIdFieldSchema = z.union([z.string(), z.number()]);
const StoreVectorFieldSchema = z.union([
  z.array(z.number()).min(1),
  z.string(),
]);
const StoreMetadataFieldSchema = z.union([
  z.record(z.string(), z.unknown()),
  z.string(),
]);
const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);
const NullableOptionalMetadata = z.preprocess(
  nullToUndefined,
  StoreMetadataFieldSchema.optional(),
);

/**
 * Pure registration schema for `sqlite_vector_store` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorStoreSchema = z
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
    idColumn: NullableOptionalString.describe(
      "Name of the ID column (default: 'id')",
    ),
    idCol: NullableOptionalString.describe("Alias for idColumn"),
    id_col: NullableOptionalString.describe("Alias for idColumn"),
    id_column: NullableOptionalString.describe("Alias for idColumn"),
    pk: NullableOptionalString.describe("Alias for idColumn"),
    primaryKey: NullableOptionalString.describe("Alias for idColumn"),
    primary_key: NullableOptionalString.describe("Alias for idColumn"),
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
    id: StoreIdFieldSchema.optional().describe(
      "Row identifier (string or number; required unless provided via an alias)",
    ),
    rowId: StoreIdFieldSchema.optional().describe("Alias for id"),
    row_id: StoreIdFieldSchema.optional().describe("Alias for id"),
    vectorId: StoreIdFieldSchema.optional().describe("Alias for id"),
    vector_id: StoreIdFieldSchema.optional().describe("Alias for id"),
    vector: StoreVectorFieldSchema.optional().describe(
      "Vector data as non-empty number array or JSON/CSV string (required unless provided via an alias)",
    ),
    vec: StoreVectorFieldSchema.optional().describe("Alias for vector"),
    embedding: StoreVectorFieldSchema.optional().describe("Alias for vector"),
    metadata: NullableOptionalMetadata.describe(
      "Additional column values to store as key-value pairs",
    ),
    meta: NullableOptionalMetadata.describe("Alias for metadata"),
  })
  .strict();

export const VectorStorePostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("id").describe("ID column name"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("vector").describe("Vector column name"),
    ),
    id: z.preprocess(
      coerceVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector data as array of numbers"),
    ),
    metadata: z.preprocess(
      coerceVectorMetadata,
      z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Additional columns to store"),
    ),
  })
  .strict();

function createVectorStoreValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorStorePostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorParams(val, {
        aliasMap: VECTOR_STORE_ALIASES,
        unwrap: (input) => unwrapVectorTupleOrMapParams(input, "store", "table"),
        isCodeMode,
        postUnwrapNormalize: (record) => {
          if ("metadata" in record && typeof record["metadata"] === "string") {
            const parsedMeta = coerceVectorMetadata(record["metadata"]);
            if (
              typeof parsedMeta === "object" &&
              parsedMeta !== null &&
              hasInvalidVectorInputValue(parsedMeta, { insideMetadata: true })
            ) {
              return INVALID_VECTOR_INPUT;
            }
            record["metadata"] = parsedMeta;
          }
          return record;
        },
      }),
    INVALID_VECTOR_INPUT,
    VectorStorePostPreprocessSchema,
  );
}

export const VectorStoreValidationSchema =
  createVectorStoreValidationSchema(true);

export const VectorStoreDirectValidationSchema =
  createVectorStoreValidationSchema(false);

export type VectorStoreInput = z.infer<typeof VectorStorePostPreprocessSchema>;
