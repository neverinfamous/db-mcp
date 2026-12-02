import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceNullBoolean,
  nullToUndefined,
  shieldSymbolInput,
} from "./tables-preprocess.js";
import {
  normalizeNullAlterOperation,
  normalizeOperation,
  preprocessAlterTableInput,
  unwrapAlterTableParams,
} from "./alter-table-preprocess.js";
import {
  INVALID_ALTER_TABLE_INPUT,
  preprocessAlterTableDirectParams,
} from "./constraints-alter-direct-preprocess.js";

export {
  normalizeNullAlterOperation,
  normalizeOperation,
  preprocessAlterTableDirectParams,
  preprocessAlterTableInput,
  unwrapAlterTableParams,
};

// ALTER TABLE Schema
// =============================================================================

const ALTER_OPERATION_ENUM = z.enum([
  "add_column",
  "rename_column",
  "drop_column",
  "rename_table",
]);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const AlterTableSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table name to alter"),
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
    operation: z
      .preprocess(nullToUndefined, ALTER_OPERATION_ENUM.optional())
      .describe(
        "ALTER TABLE operation to perform (add_column, rename_column, drop_column, or rename_table)",
      ),
    op: z
      .preprocess(nullToUndefined, ALTER_OPERATION_ENUM.optional())
      .describe("Alias for operation"),
    action: z
      .preprocess(nullToUndefined, ALTER_OPERATION_ENUM.optional())
      .describe("Alias for operation"),
    column: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Column name (required for add_column, rename_column, drop_column)",
      ),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    col: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    newName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "New name for the column (rename_column) or table (rename_table)",
      ),
    newColumn: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for newName"),
    newColumnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for newName"),
    newTable: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for newName"),
    newTableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for newName"),
    to: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for newName"),
    type: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Column type (required for add_column, e.g. 'TEXT', 'INTEGER')"),
    dataType: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for type"),
    columnType: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for type"),
    nullable: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Allow NULL values for the new column (add_column only; default: true)",
      ),
    notNull: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for nullable (set true for NOT NULL)"),
    defaultValue: z
      .unknown()
      .optional()
      .describe(
        "Default value for the new column (add_column only). Required when nullable is false.",
      ),
    default: z
      .unknown()
      .optional()
      .describe("Alias for defaultValue"),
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

const ALTER_TABLE_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["table", "tableName", "name", "tbl", "target"],
    message: "Table name cannot be empty",
  },
  {
    keys: ["column", "columnName", "col"],
    message: "Column name cannot be empty",
  },
  {
    keys: [
      "newName",
      "newColumn",
      "newColumnName",
      "newTable",
      "newTableName",
      "to",
    ],
    message: "New name cannot be empty",
  },
  {
    keys: ["type", "dataType", "columnType"],
    message: "Column type cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

const ALTER_TABLE_MIN1_KEYS: ReadonlySet<string> = new Set(["table"]);

const NoSymbolDefaultValueSchema = z
  .unknown()
  .refine((v) => typeof v !== "symbol", "Invalid default value")
  .optional();

function rejectBlankAlterTableIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(
    data,
    ctx,
    ALTER_TABLE_STRING_CHECKS,
    ALTER_TABLE_MIN1_KEYS,
  );
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_alter_table`. */
export const AlterTableDirectPostPreprocessSchema = AlterTableSchema.extend({
  table: z
    .preprocess(
      shieldSymbolInput,
      z.string().min(1, "Table name cannot be empty"),
    )
    .describe("Table name to alter"),
  operation: z
    .preprocess(shieldSymbolInput, ALTER_OPERATION_ENUM)
    .describe("ALTER TABLE operation to perform"),
  nullable: z.preprocess(
    nullToUndefined,
    z
      .boolean()
      .optional()
      .default(true)
      .describe("Allow NULL values for the new column (add_column only)"),
  ),
  defaultValue: NoSymbolDefaultValueSchema.describe(
    "Default value for the new column (add_column only). Required when nullable is false.",
  ),
  default: NoSymbolDefaultValueSchema.describe("Alias for defaultValue"),
})
  .strict()
  .superRefine(rejectBlankAlterTableIdentifiers);

/** Direct MCP handler validation schema for `sqlite_alter_table`. */
export const AlterTableValidationSchema = buildValidatedPreprocessSchema(
  preprocessAlterTableDirectParams,
  INVALID_ALTER_TABLE_INPUT,
  AlterTableDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_alter_table`. */
export const AlterTableCodeModePostPreprocessSchema = AlterTableSchema.extend({
  table: z
    .preprocess(
      shieldSymbolInput,
      z.string().min(1, "Table name cannot be empty"),
    )
    .describe("Table name to alter"),
  operation: z.preprocess(
    normalizeOperation,
    ALTER_OPERATION_ENUM.describe("ALTER TABLE operation to perform"),
  ),
  op: z
    .preprocess(normalizeNullAlterOperation, ALTER_OPERATION_ENUM.optional())
    .describe("Alias for operation"),
  action: z
    .preprocess(normalizeNullAlterOperation, ALTER_OPERATION_ENUM.optional())
    .describe("Alias for operation"),
  nullable: z.preprocess(
    coerceNullBoolean,
    z
      .boolean()
      .optional()
      .default(true)
      .describe("Allow NULL values for the new column (add_column only)"),
  ),
  notNull: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Inverted alias for nullable (set true for NOT NULL)"),
  defaultValue: NoSymbolDefaultValueSchema.describe(
    "Default value for the new column (add_column only). Required when nullable is false.",
  ),
  default: NoSymbolDefaultValueSchema.describe("Alias for defaultValue"),
}).strict();

/** Code Mode handler validation schema for `sqlite_alter_table`. */
export const AlterTableCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessAlterTableInput,
    INVALID_ALTER_TABLE_INPUT,
    AlterTableCodeModePostPreprocessSchema,
  );

export const AlterTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type AlterTableInput = z.infer<typeof AlterTableValidationSchema>;

