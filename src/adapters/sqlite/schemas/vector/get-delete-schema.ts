/**
 * Vector Get and Delete Input Schemas (Dual-Schema Architecture)
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { coerceDeleteIds, coerceGetVectorId } from "./helpers-id-meta.js";
import {
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
  VECTOR_BINARY_VALUE_KEYS,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

export const VECTOR_DELETE_ALIASES: Record<string, string> = {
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

export const VECTOR_GET_ALIASES: Record<string, string> = {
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

const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

const GetIdFieldSchema = z.union([z.string(), z.number()]);
const GetIdsAliasFieldSchema = z.union([
  z.string(),
  z.number(),
  z.array(z.union([z.string(), z.number()])),
]);
const DeleteIdsFieldSchema = z.union([
  z.array(z.union([z.string(), z.number()])),
  z.string(),
  z.number(),
]);

const DELETE_ALLOWED_BINARY_KEYS: ReadonlySet<string> = new Set([
  ...VECTOR_BINARY_VALUE_KEYS,
  "values",
]);

/**
 * Pure registration schema for `sqlite_vector_delete` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorDeleteSchema = z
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
    ids: DeleteIdsFieldSchema.optional().describe(
      "ID or list of IDs to delete (required unless provided via an alias)",
    ),
    id: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    rowId: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    row_id: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    rowIds: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    row_ids: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    vectorId: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    vector_id: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    vectorIds: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    vector_ids: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
    values: DeleteIdsFieldSchema.optional().describe("Alias for ids"),
  })
  .strict();

export const VectorDeletePostPreprocessSchema = z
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
    ids: z.preprocess(
      coerceDeleteIds,
      z.array(z.union([z.string(), z.number()])).describe("IDs to delete"),
    ),
  })
  .strict();

function createVectorDeleteValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorDeletePostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorParams(val, {
        aliasMap: VECTOR_DELETE_ALIASES,
        unwrap: (input) => unwrapVectorTupleOrMapParams(input, "delete", "table"),
        allowedBinaryKeys: DELETE_ALLOWED_BINARY_KEYS,
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorDeletePostPreprocessSchema,
  );
}

export const VectorDeleteValidationSchema =
  createVectorDeleteValidationSchema(true);

export const VectorDeleteDirectValidationSchema =
  createVectorDeleteValidationSchema(false);

/**
 * Pure registration schema for `sqlite_vector_get` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorGetSchema = z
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
    id: GetIdFieldSchema.optional().describe(
      "Row identifier (string or number; required unless provided via an alias)",
    ),
    rowId: GetIdFieldSchema.optional().describe("Alias for id"),
    row_id: GetIdFieldSchema.optional().describe("Alias for id"),
    vectorId: GetIdFieldSchema.optional().describe("Alias for id"),
    vector_id: GetIdFieldSchema.optional().describe("Alias for id"),
    ids: GetIdsAliasFieldSchema.optional().describe(
      "Alias for id (single ID or single-element array)",
    ),
    rowIds: GetIdsAliasFieldSchema.optional().describe(
      "Alias for id (single ID or single-element array)",
    ),
    row_ids: GetIdsAliasFieldSchema.optional().describe(
      "Alias for id (single ID or single-element array)",
    ),
    vectorIds: GetIdsAliasFieldSchema.optional().describe(
      "Alias for id (single ID or single-element array)",
    ),
    vector_ids: GetIdsAliasFieldSchema.optional().describe(
      "Alias for id (single ID or single-element array)",
    ),
  })
  .strict();

export const VectorGetPostPreprocessSchema = z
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
    id: z.preprocess(
      coerceGetVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
  })
  .strict();

function createVectorGetValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorGetPostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorParams(val, {
        aliasMap: VECTOR_GET_ALIASES,
        unwrap: (input) => unwrapVectorTupleOrMapParams(input, "get", "table"),
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorGetPostPreprocessSchema,
  );
}

export const VectorGetValidationSchema = createVectorGetValidationSchema(true);

export const VectorGetDirectValidationSchema =
  createVectorGetValidationSchema(false);

export type VectorDeleteInput = z.infer<typeof VectorDeletePostPreprocessSchema>;
export type VectorGetInput = z.infer<typeof VectorGetPostPreprocessSchema>;
