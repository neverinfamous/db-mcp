/**
 * Vector Dimensions Input Schema (Part 5)
 * (Count, Stats, Get, and Delete schemas re-exported from modular schema files)
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { applyVectorTableScope } from "./helpers-id-meta.js";
import {
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

export * from "./count-stats-schema.js";
export * from "./get-delete-schema.js";

export const VECTOR_DIMENSIONS_ALIASES: Record<string, string> = {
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

const DimensionsTableField = z.string().optional();
const DimensionsOptionalNullableField = z.string().nullable().optional();

/**
 * Pure top-level ZodObject registration schema for sqlite_vector_dimensions.
 * Exposes all canonical and alias parameters with descriptions and strict keys.
 */
export const VectorDimensionsSchema = z
  .object({
    table: DimensionsTableField.describe("Table name"),
    tableName: DimensionsTableField.describe("Alias for table"),
    table_name: DimensionsTableField.describe("Alias for table"),
    name: DimensionsTableField.describe("Alias for table"),
    tbl: DimensionsTableField.describe("Alias for table"),
    schema: DimensionsOptionalNullableField.describe(
      "Optional attached database schema name",
    ),
    database: DimensionsOptionalNullableField.describe("Alias for schema"),
    db: DimensionsOptionalNullableField.describe("Alias for schema"),
    alias: DimensionsOptionalNullableField.describe("Alias for schema"),
    vectorColumn: DimensionsOptionalNullableField.describe(
      "Vector column name (default: 'vector')",
    ),
    vectorCol: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    vector_column: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    vecCol: DimensionsOptionalNullableField.describe("Alias for vectorColumn"),
    vec_col: DimensionsOptionalNullableField.describe("Alias for vectorColumn"),
    embeddingColumn: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    embedding_column: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    embeddingCol: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    embedding_col: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    vecColumn: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    vec_column: DimensionsOptionalNullableField.describe(
      "Alias for vectorColumn",
    ),
    column: DimensionsOptionalNullableField.describe("Alias for vectorColumn"),
    col: DimensionsOptionalNullableField.describe("Alias for vectorColumn"),
  })
  .strict();

export const VectorDimensionsPostPreprocessSchema = z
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
  })
  .strict();

const DIMENSIONS_ALLOWED_BINARY_KEYS = new Set<string>();

/**
 * Full preprocessing + strict validation schema for sqlite_vector_dimensions handlers and Code Mode.
 */
function createVectorDimensionsValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorDimensionsPostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorParams(val, {
        aliasMap: VECTOR_DIMENSIONS_ALIASES,
        unwrap: (input) =>
          unwrapVectorTupleOrMapParams(input, "dimensions", "table"),
        allowedBinaryKeys: DIMENSIONS_ALLOWED_BINARY_KEYS,
        isCodeMode,
        postUnwrapNormalize: (record) => {
          const scoped = applyVectorTableScope(record, isCodeMode);
          if (
            typeof scoped !== "object" ||
            scoped === null ||
            Array.isArray(scoped)
          ) {
            return scoped;
          }
          // [INVARIANT]: Strip consumed valid string/nullish schema keys before .strict() validation;
          // preserve non-string/non-nullish schema values so strict schema rejects invalid types.
          return Object.fromEntries(
            Object.entries(scoped).filter(([key, value]) => {
              if (key !== "schema") {
                return true;
              }
              return (
                value !== undefined &&
                value !== null &&
                typeof value !== "string"
              );
            }),
          );
        },
      }),
    INVALID_VECTOR_INPUT,
    VectorDimensionsPostPreprocessSchema,
  );
}

export const VectorDimensionsValidationSchema =
  createVectorDimensionsValidationSchema(true);

export const VectorDimensionsDirectValidationSchema =
  createVectorDimensionsValidationSchema(false);

export type VectorDimensionsInput = z.infer<
  typeof VectorDimensionsPostPreprocessSchema
>;
