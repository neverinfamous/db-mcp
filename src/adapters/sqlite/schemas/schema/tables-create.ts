import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

/**
 * sqlite_create_table output
 */
export const CreateTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const coerceBoolean = (val: unknown): unknown => {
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

export const stripNullFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    if (rec[k] === null) {
      rec[k] = undefined;
    }
  }
};

export const stripBlankTableAliases = (rec: Record<string, unknown>): void => {
  if (typeof rec["table"] === "string" && rec["table"].trim() !== "") {
    for (const k of ["tableName", "name", "tbl"]) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        rec[k] = undefined;
      }
    }
  }
};

export const preprocessCreateColumn = (val: unknown): unknown => {
  const resolved = resolveAliasesMoved(val, {
    col: "name",
    column: "name",
    columnName: "name",
    column_name: "name",
    dataType: "type",
    columnType: "type",
    data_type: "type",
    column_type: "type",
    pk: "primaryKey",
    primary_key: "primaryKey",
    autoincrement: "autoIncrement",
    auto_increment: "autoIncrement",
    default: "defaultValue",
    default_value: "defaultValue",
    as: "generatedAs",
    generated_as: "generatedAs",
    expression: "generatedAs",
    generated_type: "generatedType",
  });
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "nullable",
      "primaryKey",
      "autoIncrement",
      "unique",
      "check",
      "generatedAs",
      "generatedType",
    ]);
    if (rec["nullable"] === undefined) {
      const notNullVal = rec["notNull"] ?? rec["not_null"];
      const coerced = coerceBoolean(notNullVal);
      if (typeof coerced === "boolean") {
        rec["nullable"] = !coerced;
      }
    }
    if (typeof rec["generatedType"] === "string") {
      rec["generatedType"] = rec["generatedType"].trim().toUpperCase();
    }
    return rec;
  }
  return resolved;
};

export const normalizeFkAction = (val: unknown): unknown => {
  if (typeof val === "string") {
    return val.trim().toUpperCase().replace(/[\s_-]+/g, " ");
  }
  return val;
};

export const CreateTableSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      temp: "temporary",
      if_not_exists: "ifNotExists",
      without_rowid: "withoutRowid",
      primary_key: "primaryKey",
      foreign_keys: "foreignKeys",
      check_constraints: "checkConstraints",
      checks: "checkConstraints",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "tableName",
        "schema",
        "temporary",
        "foreignKeys",
        "checkConstraints",
        "primaryKey",
        "ifNotExists",
        "strict",
        "withoutRowid",
      ]);
      for (const arrayKey of [
        "columns",
        "foreignKeys",
        "checkConstraints",
        "primaryKey",
      ]) {
        const fieldVal = rec[arrayKey];
        if (
          fieldVal instanceof Set ||
          Object.prototype.toString.call(fieldVal) === "[object Set]"
        ) {
          rec[arrayKey] = Array.from(fieldVal as Iterable<unknown>);
        }
      }
      stripBlankTableAliases(rec);
      return rec;
    }
    return resolved;
  },
  z
    .object({
      table: z
        .string()
        .min(1, "Table name cannot be empty")
        .describe("Name of the table to create"),
      tableName: z
        .string()
        .min(1, "Table name cannot be empty")
        .optional()
        .describe("Alias for table"),
      schema: z
        .string()
        .optional()
        .describe(
          "Database schema name (default: main, or temp/attached alias)",
        ),
      temporary: z
        .preprocess(
          coerceBoolean,
          z
            .boolean()
            .optional()
            .default(false)
            .describe("Create a temporary table in the temp schema"),
        ),
      columns: z
        .array(
          z.preprocess(
            preprocessCreateColumn,
            z.object({
              name: z.string().min(1, "Column name cannot be empty"),
              type: z
                .string()
                .regex(
                  /^[a-zA-Z0-9_]+(?:[ \t]+[a-zA-Z0-9_]+)*(?:\s*(?:\(|\[)\s*[0-9]+(?:\s*,\s*[0-9]+)?\s*(?:\)|\]))?$/,
                  "Invalid data type format",
                ),
              nullable: z.preprocess(
                coerceBoolean,
                z.boolean().optional().default(true),
              ),
              primaryKey: z.preprocess(
                coerceBoolean,
                z.boolean().optional().default(false),
              ),
              autoIncrement: z.preprocess(
                coerceBoolean,
                z.boolean().optional().default(false),
              ),
              unique: z.preprocess(
                coerceBoolean,
                z.boolean().optional().default(false),
              ),
              defaultValue: z.unknown().optional(),
              check: z
                .string()
                .min(1, "Check constraint cannot be empty")
                .optional()
                .describe(
                  "Column-level CHECK constraint (e.g., 'length(name) > 0')",
                ),
              generatedAs: z
                .string()
                .min(1, "Generated expression cannot be empty")
                .optional()
                .describe(
                  "Expression for generated column (e.g. 'price * quantity')",
                ),
              generatedType: z
                .enum(["VIRTUAL", "STORED"])
                .optional()
                .describe("Type of generated column (defaults to VIRTUAL)"),
            }),
          ),
        )
        .min(1, "At least one column definition is required")
        .max(2000)
        .describe("Column definitions"),
      foreignKeys: z
        .array(
          z.preprocess(
            (val) => {
              const resolved = resolveAliasesMoved(val, {
                referencesTable: "targetTable",
                table: "targetTable",
                referencesColumn: "targetColumn",
                references: "targetColumn",
                on_delete: "onDelete",
                on_update: "onUpdate",
              });
              if (
                typeof resolved === "object" &&
                resolved !== null &&
                !Array.isArray(resolved)
              ) {
                const rec: Record<string, unknown> = { ...resolved };
                stripNullFields(rec, ["targetColumn", "onDelete", "onUpdate"]);
                return rec;
              }
              return resolved;
            },
            z.object({
              column: z.string().min(1).describe("Local column name"),
              targetTable: z.string().min(1).describe("Target table name"),
              targetColumn: z
                .string()
                .min(1)
                .optional()
                .describe("Target column name (defaults to primary key)"),
              onDelete: z
                .preprocess(
                  normalizeFkAction,
                  z.enum([
                    "NO ACTION",
                    "RESTRICT",
                    "SET NULL",
                    "SET DEFAULT",
                    "CASCADE",
                  ]),
                )
                .optional(),
              onUpdate: z
                .preprocess(
                  normalizeFkAction,
                  z.enum([
                    "NO ACTION",
                    "RESTRICT",
                    "SET NULL",
                    "SET DEFAULT",
                    "CASCADE",
                  ]),
                )
                .optional(),
            }),
          ),
        )
        .optional()
        .describe("Foreign key constraints"),
      checkConstraints: z
        .array(z.string().min(1, "Check constraint cannot be empty"))
        .optional()
        .describe("CHECK constraints (e.g., 'price > 0')"),
      primaryKey: z
        .array(z.string().min(1, "Primary key column name cannot be empty"))
        .optional()
        .describe("Table-level composite primary key (array of column names)"),
      ifNotExists: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("Add IF NOT EXISTS clause"),
      ),
      strict: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Create a STRICT table (SQLite 3.37+). Enforces column type checking instead of dynamic typing.",
          ),
      ),
      withoutRowid: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("Create a WITHOUT ROWID table"),
      ),
    })
    .refine(
      (data) => {
        const pkColumns = data.columns.filter(
          (c) => c.primaryKey || /\bPRIMARY\s+KEY\b/i.test(c.type),
        );
        const hasTablePk = data.primaryKey && data.primaryKey.length > 0;
        if (hasTablePk && pkColumns.length > 0) return false;
        return pkColumns.length <= 1;
      },
      {
        message:
          "Multiple primary keys cannot be defined at the column level, and column-level primary keys cannot be mixed with table-level primary keys. Use table-level constraints for composite primary keys.",
        path: ["columns"],
      },
    ),
);

export type CreateTableInput = z.infer<typeof CreateTableSchema>;
