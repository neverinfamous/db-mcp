import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  stripNullFields,
  stripBlankTableAliases,
  preprocessCreateColumn,
  normalizeFkAction,
  unwrapCreateTableParams,
  preprocessCreateTableInput,
} from "./tables-preprocess.js";

export {
  coerceBoolean,
  stripNullFields,
  stripBlankTableAliases,
  preprocessCreateColumn,
  normalizeFkAction,
  unwrapCreateTableParams,
  preprocessCreateTableInput,
};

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

export const CreateTableSchema = z.preprocess(
  preprocessCreateTableInput,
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
