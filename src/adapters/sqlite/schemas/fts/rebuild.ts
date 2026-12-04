/**
 * Dual-Schema Definition for `sqlite_fts_rebuild`.
 *
 * Separates the top-level `.strict()` registration schema (`FtsRebuildSchema`)
 * from preprocessing and strict post-preprocess validation (`FtsRebuildValidationSchema`)
 * so MCP JSON Schema export exposes all parameters and descriptions without erasure.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import {
  INVALID_FTS_REBUILD_INPUT,
  preprocessFtsRebuildDirectParams,
} from "./direct-preprocess.js";
import { preprocessFtsRebuildInput } from "./rebuild-preprocess.js";

const FtsStringOptional = z.preprocess(nullToUndefined, z.string().optional());

/**
 * MCP Registration Schema for `sqlite_fts_rebuild`.
 * Pure top-level `.strict()` `ZodObject` with zero defaults or pre-parse injectors.
 */
export const FtsRebuildSchema = z
  .object({
    table: FtsStringOptional.describe("FTS5 virtual table name to rebuild."),
    tableName: FtsStringOptional.describe("Alias for table."),
    ftsTable: FtsStringOptional.describe("Alias for table."),
    table_name: FtsStringOptional.describe("Alias for table."),
    fts_table: FtsStringOptional.describe("Alias for table."),
    name: FtsStringOptional.describe("Alias for table."),
    tbl: FtsStringOptional.describe("Alias for table."),
    schema: FtsStringOptional.describe("Database schema name (default: 'main')."),
    database: FtsStringOptional.describe("Alias for schema."),
    db: FtsStringOptional.describe("Alias for schema."),
    alias: FtsStringOptional.describe("Alias for schema."),
  })
  .strict();

/** Post-preprocess canonical schema for `sqlite_fts_rebuild`. */
export const FtsRebuildPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 virtual table name to rebuild."),
    schema: z.string().optional().describe("Database schema name."),
  })
  .strict();

/** Direct MCP runtime validation schema (strict plain objects, literal JSON types). */
export const FtsRebuildValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsRebuildDirectParams,
  INVALID_FTS_REBUILD_INPUT,
  FtsRebuildPostPreprocessSchema,
);

/** Code Mode runtime validation schema with tuple/Map unwrapping and coercion. */
export const FtsRebuildCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsRebuildInput,
  INVALID_FTS_REBUILD_INPUT,
  FtsRebuildPostPreprocessSchema,
);

export type FtsRebuildInput = z.infer<typeof FtsRebuildPostPreprocessSchema>;
