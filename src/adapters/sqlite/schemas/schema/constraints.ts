import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

// List Constraints Schema
// =============================================================================

const stripNullFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    if (rec[k] === null) {
      rec[k] = undefined;
    }
  }
};

export const ListConstraintsSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      name: "table",
      tbl: "table",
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
      stripNullFields(rec, ["tableName", "name", "schema"]);
      return rec;
    }
    return resolved;
  },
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
  columns: z.array(z.string()),
  referencedColumns: z.array(z.string().nullable()),
  onUpdate: z.string(),
  onDelete: z.string(),
});

const UniqueIndexEntrySchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  origin: z.enum(["c", "u", "pk"]),
  partial: z.boolean(),
});

export const ListConstraintsOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    primaryKey: z.array(z.string()).optional(),
    foreignKeys: z.array(ForeignKeyEntrySchema).optional(),
    uniqueIndexes: z.array(UniqueIndexEntrySchema).optional(),
    checkConstraints: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);


export type ListConstraintsInput = z.infer<typeof ListConstraintsSchema>;
