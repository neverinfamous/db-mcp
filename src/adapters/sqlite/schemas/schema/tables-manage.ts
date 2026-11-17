import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNullBoolean,
  isNonPlainObject,
  nullToUndefined,
  stripBlankTableAliases,
  stripNullFields,
  unwrapListTablesParams,
} from "./tables-preprocess.js";
import {
  unwrapDescribeTableParams,
  unwrapDropTableParams,
  unwrapManageTableFields,
} from "./tables-manage-preprocess.js";
import {
  ListTablesOutputSchema,
  ListTablesSchema,
  ListTablesValidationSchema,
  ListTablesCodeModeValidationSchema,
  coerceDecimalNumber,
  coerceNullDecimalNumber,
  preprocessListTablesInput,
  type ListTablesInput,
} from "./tables-list.js";

export {
  ListTablesOutputSchema,
  ListTablesSchema,
  ListTablesValidationSchema,
  ListTablesCodeModeValidationSchema,
  coerceDecimalNumber,
  coerceNullDecimalNumber,
  preprocessListTablesInput,
  unwrapDescribeTableParams,
  unwrapDropTableParams,
  unwrapListTablesParams,
  type ListTablesInput,
};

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

const DESCRIBE_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessDescribeTableInput = (val: unknown): unknown => {
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-describe-table-input");
  }
  const unwrapped = unwrapDescribeTableParams(val);
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-describe-table-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, DESCRIBE_TABLE_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "table",
      "schema",
      ...Object.keys(DESCRIBE_TABLE_ALIAS_MAP),
    ]);
    if ("table_name" in rec) {
      Reflect.deleteProperty(rec, "table_name");
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    stripBlankTableAliases(rec);
    return rec;
  }
  return resolved;
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const DescribeTableSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the table to describe"),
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
  })
  .strict();

export const DescribeTableValidationSchema = z.preprocess(
  preprocessDescribeTableInput,
  DescribeTableSchema.extend({
    table: z
      .string()
      .min(1, "Table name cannot be empty")
      .describe("Name of the table to describe"),
  }).strict(),
);

const DROP_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessDropTableInput = (val: unknown): unknown => {
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-drop-table-input");
  }
  const unwrapped = unwrapDropTableParams(val);
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-drop-table-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, DROP_TABLE_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "table",
      "ifExists",
      "schema",
      ...Object.keys(DROP_TABLE_ALIAS_MAP),
    ]);
    for (const snakeAlias of ["table_name", "if_exists", "ignore_missing"]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "ifExists",
      "ignoreMissing",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    stripBlankTableAliases(rec);
    return rec;
  }
  return resolved;
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const DropTableSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the table to drop"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    ifExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Add IF EXISTS clause (default: false)"),
    ignoreMissing: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for ifExists"),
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

export const DropTableValidationSchema = z.preprocess(
  preprocessDropTableInput,
  DropTableSchema.extend({
    table: z
      .string()
      .min(1, "Table name cannot be empty")
      .describe("Name of the table to drop"),
    ifExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Add IF EXISTS clause"),
  }).strict(),
);

export type DescribeTableInput = z.infer<typeof DescribeTableValidationSchema>;
export type DropTableInput = z.infer<typeof DropTableValidationSchema>;
