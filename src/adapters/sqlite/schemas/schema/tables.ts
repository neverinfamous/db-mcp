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
    withoutRowid: z.boolean().optional(),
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

const stripBlankTableAliases = (rec: Record<string, unknown>): void => {
  if (typeof rec["table"] === "string" && rec["table"].trim() !== "") {
    for (const k of ["tableName", "name", "tbl"]) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        rec[k] = undefined;
      }
    }
  }
};

const preprocessCreateColumn = (val: unknown): unknown => {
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

const normalizeFkAction = (val: unknown): unknown => {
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


export const DescribeTableSchema = z.preprocess(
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
      stripBlankTableAliases(rec);
      return rec;
    }
    return resolved;
  },
  z.object({
    table: z.string().min(1, "Table name cannot be empty").describe("Name of the table to describe"),
    tableName: z.string().min(1, "Table name cannot be empty").optional().describe("Alias for table"),
    name: z.string().min(1, "Table name cannot be empty").optional().describe("Alias for table"),
    schema: z.string().optional().describe("Database schema name (default: main, or temp/attached alias)"),
  })
);

export const DropTableSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      tableName: "table",
      name: "table",
      tbl: "table",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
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
      stripNullFields(rec, ["tableName", "name", "ifExists", "schema"]);
      stripBlankTableAliases(rec);
      return rec;
    }
    return resolved;
  },
  z.object({
    table: z.string().min(1, "Table name cannot be empty").describe("Name of the table to drop"),
    tableName: z.string().min(1, "Table name cannot be empty").optional().describe("Alias for table"),
    name: z.string().min(1, "Table name cannot be empty").optional().describe("Alias for table"),
    ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false).describe("Add IF EXISTS clause")),
    schema: z.string().optional().describe("Database schema name (default: main, or temp/attached alias)"),
  })
);

const coerceDecimalNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (trimmed === "") return val;
    if (/^[+-]?0[xbo]/i.test(trimmed)) return val;
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      return Object.is(num, -0) ? 0 : num;
    }
  }
  return val;
};

export const ListTablesSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      pattern: "search",
      filter: "search",
      like: "search",
      query: "search",
      name: "search",
      table: "search",
      tableName: "search",
      tbl: "search",
      excludeSystem: "excludeSystemTables",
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
        "excludeSystemTables",
        "includeSystemTables",
        "includeSystem",
        "limit",
        "offset",
        "search",
        "schema",
      ]);
      if (rec["excludeSystemTables"] === undefined) {
        const inc = rec["includeSystemTables"] ?? rec["includeSystem"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          rec["excludeSystemTables"] =
            typeof coerced === "boolean" ? !coerced : coerced;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.)",
        ),
    ),
    limit: z.preprocess(
      coerceDecimalNumber,
      z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .default(100)
        .describe("Maximum number of tables to return"),
    ),
    offset: z.preprocess(
      coerceDecimalNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .default(0)
        .describe("Offset for pagination"),
    ),
    search: z
      .string()
      .optional()
      .describe("Optional search term to filter table names"),
    schema: z
      .string()
      .optional()
      .describe(
        "Optional database schema name to filter tables (e.g., 'main', 'temp', or attached database alias)",
      ),
  }),
);

export type CreateTableInput = z.infer<typeof CreateTableSchema>;
export type DescribeTableInput = z.infer<typeof DescribeTableSchema>;
export type DropTableInput = z.infer<typeof DropTableSchema>;

export type ListTablesInput = z.infer<typeof ListTablesSchema>;
