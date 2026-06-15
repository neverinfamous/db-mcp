import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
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

/**
 * Table entry for list_tables
 */
const TableEntrySchema = z.object({
  name: z.string(),
  type: z.string(),
  rowCount: z.number().optional(),
  columnCount: z.number(),
});

/**
 * sqlite_list_tables output
 */
export const ListTablesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    tables: z.array(TableEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Column info for describe_table
 */
const ColumnInfoSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean().optional(),
  primaryKey: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
  isGenerated: z.boolean().optional(),
  generatedExpression: z.string().optional(),
  generatedType: z.enum(["VIRTUAL", "STORED"]).optional(),
});

/**
 * sqlite_describe_table output
 */
export const DescribeTableOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    strict: z.boolean().optional(),
    rowCount: z.number().optional(),
    columns: z.array(ColumnInfoSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_table output
 */
export const DropTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Index entry for get_indexes
 */
const IndexEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  sql: z.string(),
});

/**
 * sqlite_get_indexes output
 */
export const GetIndexesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    indexes: z.array(IndexEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_index output
 */
export const CreateIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_index output
 */
export const DropIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CreateTableSchema = z.object({
  table: z.string().default("").describe("Name of the table to create"),
  tableName: z.string().optional().describe("Alias for table"),
  columns: z
    .array(
      z.object({
        name: z.string(),
        type: z.string(),
        nullable: z.boolean().optional().default(true),
        primaryKey: z.boolean().optional().default(false),
        unique: z.boolean().optional().default(false),
        defaultValue: z.unknown().optional(),
      }),
    )
    .describe("Column definitions"),
  foreignKeys: z
    .array(
      z.object({
        column: z.string().describe("Local column name"),
        targetTable: z.string().describe("Target table name"),
        targetColumn: z
          .string()
          .optional()
          .describe("Target column name (defaults to primary key)"),
        onDelete: z
          .enum(["NO ACTION", "RESTRICT", "SET NULL", "SET DEFAULT", "CASCADE"])
          .optional(),
        onUpdate: z
          .enum(["NO ACTION", "RESTRICT", "SET NULL", "SET DEFAULT", "CASCADE"])
          .optional(),
      }),
    )
    .optional()
    .describe("Foreign key constraints"),
  checkConstraints: z
    .array(z.string())
    .optional()
    .describe("CHECK constraints (e.g., 'price > 0')"),
  ifNotExists: z
    .boolean()
    .optional()
    .default(true)
    .describe("Add IF NOT EXISTS clause"),
  strict: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Create a STRICT table (SQLite 3.37+). Enforces column type checking instead of dynamic typing.",
    ),
});

export const DescribeTableSchema = z.object({
  table: z.string().default("").describe("Name of the table to describe"),
  tableName: z.string().optional().describe("Alias for table"),
});

export const DropTableSchema = z.object({
  table: z.string().default("").describe("Name of the table to drop"),
  tableName: z.string().optional().describe("Alias for table"),
  ifExists: z
    .boolean()
    .optional()
    .default(true)
    .describe("Add IF EXISTS clause"),
});

export const CreateIndexSchema = z.object({
  indexName: z.string().default("").describe("Name of the index"),
  name: z.string().optional().describe("Alias for indexName"),
  table: z.string().default("").describe("Table to create index on"),
  tableName: z.string().optional().describe("Alias for table"),
  columns: z.array(z.string()).describe("Columns to index"),
  unique: z.boolean().optional().default(false).describe("Create unique index"),
  ifNotExists: z.boolean().optional().default(true),
});

export const GetIndexesSchema = z.object({
  table: z.string().optional().describe("Filter indexes by table name"),
  tableName: z.string().optional().describe("Alias for table"),
  excludeSystemIndexes: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "Exclude SpatiaLite system indexes (idx_spatial_ref_sys, idx_srid_geocols, etc.)",
    ),
});

export const DropIndexSchema = z.object({
  indexName: z.string().default("").describe("Name of the index to drop"),
  name: z.string().optional().describe("Alias for indexName"),
  ifExists: z
    .boolean()
    .optional()
    .default(true)
    .describe("Add IF EXISTS clause"),
});

export const ListTablesSchema = z.object({
  excludeSystemTables: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.)",
    ),
});

// =============================================================================
// List Triggers Schema
// =============================================================================

export const ListTriggersSchema = z.object({
  table: z
    .string()
    .optional()
    .describe("Filter triggers by associated table name"),
});

const TriggerEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  event: z.string().describe("INSERT, UPDATE, or DELETE"),
  timing: z.string().describe("BEFORE, AFTER, or INSTEAD OF"),
  sql: z.string(),
});

export const ListTriggersOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    triggers: z.array(TriggerEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// List Constraints Schema
// =============================================================================

export const ListConstraintsSchema = z.object({
  table: z.string().describe("Table name to inspect constraints for"),
});

const ForeignKeyEntrySchema = z.object({
  id: z.number(),
  table: z.string(),
  from: z.string(),
  to: z.string(),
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
    checkConstraints: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type CreateTableInput = z.infer<typeof CreateTableSchema>;
export type DescribeTableInput = z.infer<typeof DescribeTableSchema>;
export type DropTableInput = z.infer<typeof DropTableSchema>;
export type CreateIndexInput = z.infer<typeof CreateIndexSchema>;
export type GetIndexesInput = z.infer<typeof GetIndexesSchema>;
export type DropIndexInput = z.infer<typeof DropIndexSchema>;
export type ListTablesInput = z.infer<typeof ListTablesSchema>;
export type ListTriggersInput = z.infer<typeof ListTriggersSchema>;
export type ListConstraintsInput = z.infer<typeof ListConstraintsSchema>;

// =============================================================================
// ALTER TABLE Schema
// =============================================================================

export const AlterTableSchema = z.object({
  table: z.string().describe("Table name to alter"),
  operation: z
    .enum(["add_column", "rename_column", "drop_column", "rename_table"])
    .describe("ALTER TABLE operation to perform"),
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
  nullable: z
    .boolean()
    .optional()
    .default(true)
    .describe("Allow NULL values for the new column (add_column only)"),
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

// =============================================================================
// CREATE / DROP TRIGGER Schemas
// =============================================================================

export const CreateTriggerSchema = z.object({
  name: z.string().describe("Trigger name"),
  table: z.string().describe("Table the trigger is attached to"),
  timing: z
    .enum(["BEFORE", "AFTER", "INSTEAD OF"])
    .describe("When the trigger fires relative to the event"),
  event: z
    .enum(["INSERT", "UPDATE", "DELETE"])
    .describe("DML event that activates the trigger"),
  body: z
    .string()
    .describe(
      "SQL statements to execute (e.g. \"INSERT INTO log(msg) VALUES ('row changed')\")",
    ),
  columns: z
    .array(z.string())
    .optional()
    .describe(
      "Specific columns for UPDATE triggers (e.g. ['name', 'email'] → UPDATE OF name, email)",
    ),
  whenClause: z
    .string()
    .optional()
    .describe('Optional WHEN condition (e.g. "NEW.status != OLD.status")'),
  forEachRow: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "FOR EACH ROW (default: true). SQLite only supports row-level triggers.",
    ),
  ifNotExists: z
    .boolean()
    .optional()
    .default(true)
    .describe("Add IF NOT EXISTS clause"),
  temporary: z
    .boolean()
    .optional()
    .default(false)
    .describe("Create a temporary trigger (TEMP)"),
});

export const CreateTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const DropTriggerSchema = z.object({
  name: z.string().describe("Trigger name to drop"),
  ifExists: z
    .boolean()
    .optional()
    .default(false)
    .describe("Add IF EXISTS clause"),
});

export const DropTriggerOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type CreateTriggerInput = z.infer<typeof CreateTriggerSchema>;
export type DropTriggerInput = z.infer<typeof DropTriggerSchema>;

/**
 * View entry for list_views
 */
const ViewEntrySchema = z.object({
  name: z.string(),
  sql: z.string().nullable(),
});

/**
 * sqlite_list_views output
 */
export const ListViewsOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    views: z.array(ViewEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CreateViewSchema = z.object({
  viewName: z.string().describe("Name of the view"),
  selectQuery: z.string().describe("SELECT query for view definition"),
  replace: z.boolean().optional().default(false),
});

export const ListViewsSchema = z.object({
  pattern: z
    .string()
    .optional()
    .describe("Optional LIKE pattern to filter views"),
  excludeSystemViews: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "Exclude SpatiaLite system views (default: true). Set to false to include all views.",
    ),
});

export const DropViewSchema = z.object({
  viewName: z.string().describe("Name of the view to drop"),
  ifExists: z.boolean().optional().default(false),
});

export type CreateViewInput = z.infer<typeof CreateViewSchema>;
export type ListViewsInput = z.infer<typeof ListViewsSchema>;
export type DropViewInput = z.infer<typeof DropViewSchema>;
/**
 * sqlite_generate_series output
 */
export const GenerateSeriesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    values: z.array(z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const GenerateSeriesSchema = z.object({
  start: z.number().describe("Start value"),
  stop: z.number().describe("Stop value"),
  step: z.preprocess(
    coerceNumber,
    z.number().optional().default(1).describe("Step value"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .optional()
      .default(100)
      .describe("Maximum number of values to return (default: 100, max: 1000)"),
  ),
});

export type GenerateSeriesInput = z.infer<typeof GenerateSeriesSchema>;
