import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

// ALTER TABLE Schema
// =============================================================================

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

const normalizeOperation = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (lower === "add" || lower === "add_col") return "add_column";
    if (lower === "rename_col") return "rename_column";
    if (lower === "drop" || lower === "drop_col") return "drop_column";
    if (lower === "rename" || lower === "rename_tbl") return "rename_table";
    return lower;
  }
  return val;
};

export const AlterTableSchema = z.object({
  table: z.string().describe("Table name to alter"),
  operation: z.preprocess(
    normalizeOperation,
    z
      .enum(["add_column", "rename_column", "drop_column", "rename_table"])
      .describe("ALTER TABLE operation to perform"),
  ),
  column: z
    .string()
    .optional()
    .describe(
      "Column name (required for add_column, rename_column, drop_column)",
    ),
  newName: z
    .string()
    .optional()
    .describe(
      "New name for the column (rename_column) or table (rename_table)",
    ),
  type: z
    .string()
    .optional()
    .describe("Column type (required for add_column, e.g. 'TEXT', 'INTEGER')"),
  nullable: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(true)
      .describe("Allow NULL values for the new column (add_column only)"),
  ),
  defaultValue: z
    .unknown()
    .optional()
    .describe(
      "Default value for the new column (add_column only). Required when nullable is false.",
    ),
});

export const AlterTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type AlterTableInput = z.infer<typeof AlterTableSchema>;

