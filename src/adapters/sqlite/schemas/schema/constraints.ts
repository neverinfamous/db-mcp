import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

// List Constraints Schema
// =============================================================================

export const ListConstraintsSchema = z.object({
  table: z.string().describe("Table name to inspect constraints for"),
});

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
