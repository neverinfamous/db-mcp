import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isNonPlainObject,
  nullToUndefined,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDescribeTableParams,
  unwrapManageTableFields,
} from "./tables-manage-preprocess.js";

// List Constraints Schema
// =============================================================================

const LIST_CONSTRAINTS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  target: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessListConstraintsInput = (val: unknown): unknown => {
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-list-constraints-input");
  }
  const unwrapped = unwrapDescribeTableParams(val);
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-list-constraints-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, LIST_CONSTRAINTS_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "table",
      "schema",
      ...Object.keys(LIST_CONSTRAINTS_ALIAS_MAP),
    ]);
    if ("table_name" in rec) {
      Reflect.deleteProperty(rec, "table_name");
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "target",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    stripBlankTableAliases(rec);
    if (
      typeof rec["table"] === "string" &&
      rec["table"].trim() !== "" &&
      typeof rec["target"] === "string" &&
      rec["target"].trim() === ""
    ) {
      Reflect.deleteProperty(rec, "target");
    }
    return rec;
  }
  return resolved;
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const ListConstraintsSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table name to inspect constraints for"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    target: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Database schema name (default: main, or temp/attached alias)"),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
  })
  .strict();

export const ListConstraintsValidationSchema = z.preprocess(
  preprocessListConstraintsInput,
  ListConstraintsSchema.extend({
    table: z
      .string()
      .min(1, "Table name cannot be empty")
      .describe("Table name to inspect constraints for"),
  }).strict(),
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

export type ListConstraintsInput = z.infer<
  typeof ListConstraintsValidationSchema
>;
