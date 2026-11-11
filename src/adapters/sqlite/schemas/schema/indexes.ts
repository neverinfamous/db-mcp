import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  nullToUndefined,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDropObjectParams,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";
import {
  coerceColumns,
  coerceNullColumns,
  preprocessCreateIndexInput,
  preprocessGetIndexesInput,
} from "./indexes-preprocess.js";

export { preprocessCreateIndexInput, preprocessGetIndexesInput };

/**
 * Index entry for get_indexes
 */

const IndexEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean().optional(),
  sql: z.string(),
});

/**
 * sqlite_get_indexes output
 */
export const GetIndexesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    indexes: z.array(IndexEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_index output
 */
export const CreateIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_index output
 */
export const DropIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const CreateIndexSchema = z
  .object({
    indexName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the index to create"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    index: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table to create the index on"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
      ),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    columns: z
      .preprocess(coerceNullColumns, z.array(z.string()).optional())
      .describe("Columns or expressions to index"),
    cols: z
      .preprocess(coerceNullColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    column: z
      .preprocess(coerceNullColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    col: z
      .preprocess(coerceNullColumns, z.array(z.string()).optional())
      .describe("Alias for columns"),
    unique: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Create a UNIQUE index (default: false)"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Add IF NOT EXISTS clause (default: true)"),
    condition: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional WHERE condition for partial indexes"),
    where: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    whereClause: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    filter: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    conditions: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
  })
  .strict();

export const CreateIndexValidationSchema = z.preprocess(
  preprocessCreateIndexInput,
  CreateIndexSchema.extend({
    indexName: z.string().describe("Name of the index to create"),
    table: z.string().describe("Table to create the index on"),
    columns: z
      .preprocess(coerceColumns, z.array(z.string()))
      .describe("Columns or expressions to index"),
    unique: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Create a UNIQUE index"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe("Add IF NOT EXISTS clause"),
  }).strict(),
);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const GetIndexesSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Filter indexes by table name"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Filter indexes by database schema (e.g., 'main', 'temp', or attached database)",
      ),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    excludeSystemIndexes: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system indexes and virtual-table shadow indexes (default: true)",
      ),
    excludeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Include SpatiaLite system indexes and virtual-table shadow indexes (inverted alias for excludeSystemIndexes)",
      ),
    includeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();

export const GetIndexesValidationSchema = z.preprocess(
  preprocessGetIndexesInput,
  GetIndexesSchema.extend({
    excludeSystemIndexes: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe(
        "Exclude SpatiaLite system indexes and virtual-table shadow indexes",
      ),
  }).strict(),
);

export const DropIndexSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapDropObjectParams(val, "indexName", [
      "indexName",
      "index_name",
      "index",
      "name",
    ]);
    const resolved = resolveAliasesMoved(unwrapped, {
      name: "indexName",
      index: "indexName",
      index_name: "indexName",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
      ignore_missing: "ifExists",
      database: "schema",
      db: "schema",
      alias: "schema",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "name",
        "index",
        "index_name",
        "schema",
        "database",
        "db",
        "alias",
        "ifExists",
        "if_exists",
        "ignoreMissing",
        "ignore_missing",
      ]);
      unwrapManageTargetFields(rec, "indexName", [
        "indexName",
        "name",
        "index",
        "index_name",
        "schema",
        "ifExists",
      ]);
      if (
        typeof rec["indexName"] === "string" &&
        rec["indexName"].trim() !== ""
      ) {
        for (const k of ["name", "index", "index_name"]) {
          if (typeof rec[k] === "string" && rec[k].trim() === "") {
            rec[k] = undefined;
          }
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    indexName: z.string().describe("Name of the index to drop"),
    name: z.string().optional().describe("Alias for indexName"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema alias (e.g., 'main', 'temp', or attached database)"),
    ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Add IF EXISTS clause"),
  })
);

export type CreateIndexInput = z.infer<typeof CreateIndexValidationSchema>;
export type GetIndexesInput = z.infer<typeof GetIndexesValidationSchema>;
export type DropIndexInput = z.infer<typeof DropIndexSchema>;
