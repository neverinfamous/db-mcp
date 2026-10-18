import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliases } from "../../types.js";

// List Constraints Schema
// =============================================================================

export const ListConstraintsSchema = z.preprocess(
  (val) =>
    resolveAliases(val, {
      tableName: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
    }),
  z.object({
    table: z.string().describe("Table name to inspect constraints for"),
    tableName: z.string().optional().describe("Alias for table"),
    name: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe(
        "Database schema name (default: main, or temp/attached alias)",
      ),
  }),
);

const ForeignKeyEntrySchema = z.object({
  id: z.number(),
  table: z.string(),
  from: z.string(),
  to: z.string().nullable(),
  onUpdate: z.string(),
  onDelete: z.string(),
});

const UniqueIndexEntrySchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
});

export const ListConstraintsOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    primaryKey: z.array(z.string()).optional(),
    foreignKeys: z.array(ForeignKeyEntrySchema).optional(),
    uniqueIndexes: z.array(UniqueIndexEntrySchema).optional(),
    uniqueConstraints: z.array(UniqueIndexEntrySchema).optional(),
    checkConstraints: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);


export type ListConstraintsInput = z.infer<typeof ListConstraintsSchema>;
