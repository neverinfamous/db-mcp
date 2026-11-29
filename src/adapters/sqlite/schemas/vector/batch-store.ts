/**
 * Vector Batch Store Input Schemas (Dual-Schema Architecture)
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { coerceNumberArray } from "./helpers-coercion.js";
import { coerceVectorId, coerceVectorMetadata } from "./helpers-id-meta.js";
import { INVALID_VECTOR_INPUT } from "./helpers-strict.js";
import {
  coerceBatchStoreItem,
  coerceBatchStoreItems,
  normalizeBatchStoreInput,
  VECTOR_BATCH_STORE_ALIASES,
} from "./batch-store-strict.js";
import { VectorBatchStoreDirectValidationSchema } from "./direct-batch-store.js";

export {
  coerceBatchStoreItems,
  normalizeBatchStoreInput,
  VECTOR_BATCH_STORE_ALIASES,
  VectorBatchStoreDirectValidationSchema,
};

const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

const BatchStoreItemObjectRegistrationSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).optional().describe("Row identifier"),
  vector: z
    .union([z.array(z.number()).min(1), z.string()])
    .optional()
    .describe("Vector data as array of numbers or JSON/CSV string"),
  metadata: z
    .preprocess(
      nullToUndefined,
      z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
    )
    .describe("Additional column values to store"),
});

const BatchStoreItemsFieldSchema = z.union([
  z.array(
    z.union([
      BatchStoreItemObjectRegistrationSchema,
      z.array(z.unknown()),
      z.string(),
    ]),
  ),
  z.record(z.string(), z.unknown()),
  z.string(),
]);

/**
 * Pure registration schema for `sqlite_vector_batch_store` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorBatchStoreSchema = z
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
    items: BatchStoreItemsFieldSchema.optional().describe(
      "Array of { id, vector, metadata? } items (or JSON string / tuple / ID-vector map) to store",
    ),
    rows: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
    vectors: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
    data: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
    records: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
    entries: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
    batch: BatchStoreItemsFieldSchema.optional().describe("Alias for items"),
  })
  .strict();

export const VectorBatchStoreItemPostSchema = z
  .object({
    id: z.preprocess(
      coerceVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z
      .preprocess(
        coerceNumberArray,
        z
          .array(z.number().finite())
          .min(1)
          .max(10000, "Vector dimensions cannot exceed 10000")
          .describe("Vector data as array of numbers"),
      )
      .describe("Vector data"),
    metadata: z.preprocess(
      coerceVectorMetadata,
      z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Additional columns to store"),
    ),
  })
  .strict();

export const VectorBatchStorePostPreprocessSchema = z
  .object({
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
    items: buildValidatedPreprocessSchema(
      coerceBatchStoreItems,
      INVALID_VECTOR_INPUT,
      z
        .array(
          buildValidatedPreprocessSchema(
            coerceBatchStoreItem,
            INVALID_VECTOR_INPUT,
            VectorBatchStoreItemPostSchema,
          ),
        )
        .max(10000, "Batch store items cannot exceed 10000"),
    ).describe("Array of items to store"),
  })
  .strict();

export const VectorBatchStoreValidationSchema = buildValidatedPreprocessSchema(
  (val) => normalizeBatchStoreInput(val, true),
  INVALID_VECTOR_INPUT,
  VectorBatchStorePostPreprocessSchema,
);

export type VectorBatchStoreInput = z.infer<
  typeof VectorBatchStorePostPreprocessSchema
>;
