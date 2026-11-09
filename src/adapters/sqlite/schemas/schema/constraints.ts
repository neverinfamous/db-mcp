import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDescribeTableParams,
  unwrapManageTableFields,
} from "./tables-manage-preprocess.js";

// List Constraints Schema
// =============================================================================

export const ListConstraintsSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapDescribeTableParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      target: "table",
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
      unwrapManageTableFields(rec, ["table", "tableName", "name", "schema"]);
      stripBlankTableAliases(rec);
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
