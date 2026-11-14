/**
 * Vector Dimensions Input Schema (Part 5)
 * (Count, Stats, Get, and Delete schemas re-exported from modular schema files)
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import { applyVectorTableScope } from "./helpers-id-meta.js";

export * from "./count-stats-schema.js";
export * from "./get-delete-schema.js";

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

export type VectorDimensionsInput = z.infer<typeof VectorDimensionsSchema>;
