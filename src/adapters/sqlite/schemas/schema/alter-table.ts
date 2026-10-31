import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

// ALTER TABLE Schema
// =============================================================================

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

const normalizeOperation = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (lower === "add" || lower === "add_col" || lower === "addcolumn")
      return "add_column";
    if (lower === "rename_col" || lower === "renamecolumn")
      return "rename_column";
    if (lower === "drop" || lower === "drop_col" || lower === "dropcolumn")
      return "drop_column";
    if (
      lower === "rename" ||
      lower === "rename_tbl" ||
      lower === "renametable"
    )
      return "rename_table";
    return lower;
  }
  return val;
};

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

export const AlterTableSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      name: "table",
      tbl: "table",
      op: "operation",
      action: "operation",
      columnName: "column",
      col: "column",
      newColumn: "newName",
      newColumnName: "newName",
      newTable: "newName",
      newTableName: "newName",
      to: "newName",
      dataType: "type",
      columnType: "type",
      default: "defaultValue",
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
        "column",
        "newName",
        "type",
        "nullable",
        "schema",
      ]);
      if (rec["nullable"] === undefined) {
        const notNullVal = rec["notNull"] ?? rec["not_null"];
        const coerced = coerceBoolean(notNullVal);
        if (typeof coerced === "boolean") {
          rec["nullable"] = !coerced;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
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
    schema: z
      .string()
      .optional()
      .describe(
        "Database schema name (default: main, or temp/attached alias)",
      ),
  }),
);

export const AlterTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type AlterTableInput = z.infer<typeof AlterTableSchema>;

