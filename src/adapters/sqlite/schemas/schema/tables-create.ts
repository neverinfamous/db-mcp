import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  nullToUndefined,
  stripNullFields,
  stripBlankTableAliases,
  unwrapCreateTableParams,
  preprocessCreateTableInput,
} from "./tables-preprocess.js";
import {
  coerceCheckConstraintsField,
  coerceColumnsField,
  coerceForeignKeysField,
  coercePrimaryKeyField,
  normalizeFkAction,
  preprocessCreateColumn,
  preprocessCreateForeignKey,
} from "./tables-create-preprocess.js";

export {
  coerceBoolean,
  stripNullFields,
  stripBlankTableAliases,
  preprocessCreateColumn,
  preprocessCreateForeignKey,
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

const CreateTableColumnSchema = z.preprocess(
  preprocessCreateColumn,
  z
    .object({
      name: z
        .string()
        .min(1, "Column name cannot be empty")
        .describe("Column name"),
      type: z
        .string()
        .regex(
          /^[a-zA-Z0-9_]+(?:[ \t]+[a-zA-Z0-9_]+)*(?:\s*(?:\(|\[)\s*[0-9]+(?:\s*,\s*[0-9]+)?\s*(?:\)|\]))?$/,
          "Invalid data type format",
        )
        .describe(
          "SQLite column data type (e.g., INTEGER, TEXT, REAL, BLOB, ANY)",
        ),
      nullable: z
        .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
        .describe("Whether the column allows NULL values (default: true)"),
      primaryKey: z
        .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
        .describe(
          "Whether this column is the single-column PRIMARY KEY (default: false)",
        ),
      autoIncrement: z
        .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
        .describe(
          "Enable AUTOINCREMENT on an INTEGER PRIMARY KEY column (default: false)",
        ),
      unique: z
        .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
        .describe("Add a column-level UNIQUE constraint (default: false)"),
      defaultValue: z
        .unknown()
        .optional()
        .describe(
          "Default column value (literal string, number, boolean, null, or SQL expression like 'CURRENT_TIMESTAMP')",
        ),
      check: z
        .preprocess(
          nullToUndefined,
          z.string().min(1, "Check constraint cannot be empty").optional(),
        )
        .describe("Column-level CHECK constraint expression"),
      generatedAs: z
        .preprocess(
          nullToUndefined,
          z.string().min(1, "Generated expression cannot be empty").optional(),
        )
        .describe(
          "Expression for generated column (e.g., 'price * quantity')",
        ),
      generatedType: z
        .preprocess(nullToUndefined, z.enum(["VIRTUAL", "STORED"]).optional())
        .describe("Type of generated column (defaults to VIRTUAL)"),
    })
    .strict(),
);

const FkActionEnum = z.enum([
  "NO ACTION",
  "RESTRICT",
  "SET NULL",
  "SET DEFAULT",
  "CASCADE",
]);

const CreateTableForeignKeySchema = z.preprocess(
  preprocessCreateForeignKey,
  z
    .object({
      column: z.string().min(1).describe("Local column name"),
      targetTable: z.string().min(1).describe("Target table name"),
      targetColumn: z
        .preprocess(nullToUndefined, z.string().min(1).optional())
        .describe("Target column name (defaults to primary key)"),
      onDelete: z
        .preprocess(normalizeFkAction, FkActionEnum.optional())
        .describe("Referential action on parent row DELETE"),
      onUpdate: z
        .preprocess(normalizeFkAction, FkActionEnum.optional())
        .describe("Referential action on parent key UPDATE"),
    })
    .strict(),
);

const validatePkExclusivity = (data: {
  columns: { primaryKey?: boolean | undefined; type: string }[];
  primaryKey?: string[] | undefined;
}): boolean => {
  const pkColumns = data.columns.filter(
    (c) => (c.primaryKey ?? false) || /\bPRIMARY\s+KEY\b/i.test(c.type),
  );
  const hasTablePk =
    data.primaryKey !== undefined && data.primaryKey.length > 0;
  if (hasTablePk && pkColumns.length > 0) return false;
  return pkColumns.length <= 1;
};

const PK_EXCLUSIVITY_ERROR = {
  message:
    "Multiple primary keys cannot be defined at the column level, and column-level primary keys cannot be mixed with table-level primary keys. Use table-level constraints for composite primary keys.",
  path: ["columns"],
};

const CreateTableBaseObjectSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the table to create"),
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
    temporary: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Create a temporary table in the temp schema (default: false)"),
    temp: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for temporary"),
    columns: z
      .preprocess(
        coerceColumnsField,
        z
          .array(CreateTableColumnSchema)
          .min(1, "At least one column definition is required")
          .max(2000),
      )
      .describe("Column definitions"),
    foreignKeys: z
      .preprocess(
        coerceForeignKeysField,
        z.array(CreateTableForeignKeySchema).optional(),
      )
      .describe("Foreign key constraints"),
    checkConstraints: z
      .preprocess(
        coerceCheckConstraintsField,
        z.array(z.string().min(1, "Check constraint cannot be empty")).optional(),
      )
      .describe("Table-level CHECK constraint expressions"),
    primaryKey: z
      .preprocess(
        coercePrimaryKeyField,
        z
          .array(z.string().min(1, "Primary key column name cannot be empty"))
          .optional(),
      )
      .describe("Table-level composite primary key (array of column names)"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Add IF NOT EXISTS clause (default: true)"),
    strict: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Create a STRICT table (SQLite 3.37+). Enforces column type checking instead of dynamic typing (default: false).",
      ),
    withoutRowid: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Create a WITHOUT ROWID table (default: false)"),
  })
  .strict();

// [INVARIANT] Registration schema must remain a top-level ZodObject (.strict())
// without top-level z.preprocess or pre-parse defaults so MCP tools/list exposes
// all properties and additionalProperties: false without clobbering aliases.
export const CreateTableSchema = CreateTableBaseObjectSchema.refine(
  validatePkExclusivity,
  PK_EXCLUSIVITY_ERROR,
);

export const CreateTableValidationSchema = z.preprocess(
  preprocessCreateTableInput,
  CreateTableBaseObjectSchema.extend({
    table: z
      .string()
      .min(1, "Table name cannot be empty")
      .describe("Name of the table to create"),
    temporary: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Create a temporary table in the temp schema"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe("Add IF NOT EXISTS clause"),
    strict: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe(
        "Create a STRICT table (SQLite 3.37+). Enforces column type checking instead of dynamic typing.",
      ),
    withoutRowid: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Create a WITHOUT ROWID table"),
  })
    .strict()
    .refine(validatePkExclusivity, PK_EXCLUSIVITY_ERROR),
);

export type CreateTableInput = z.infer<typeof CreateTableValidationSchema>;
