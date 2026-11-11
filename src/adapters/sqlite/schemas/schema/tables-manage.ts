import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  isNonPlainObject,
  isSetLike,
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

export {
  unwrapDescribeTableParams,
  unwrapDropTableParams,
  unwrapListTablesParams,
};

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

export const coerceDecimalNumber = (val: unknown): unknown => {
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

export const coerceNullDecimalNumber = (val: unknown): unknown =>
  val === null ? undefined : coerceDecimalNumber(val);

const LIST_TABLES_ALIAS_MAP: Record<string, string> = {
  pattern: "search",
  filter: "search",
  like: "search",
  query: "search",
  name: "search",
  table: "search",
  tableName: "search",
  table_name: "search",
  tbl: "search",
  excludeSystem: "excludeSystemTables",
  exclude_system: "excludeSystemTables",
  exclude_system_tables: "excludeSystemTables",
  include_system_tables: "includeSystemTables",
  include_system: "includeSystem",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessListTablesInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-list-tables-input");
  }
  const unwrapped = unwrapListTablesParams(val);
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-list-tables-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, LIST_TABLES_ALIAS_MAP);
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
      ...Object.keys(LIST_TABLES_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "table_name",
      "exclude_system",
      "exclude_system_tables",
      "include_system_tables",
      "include_system",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    const unpackedSearch = isSetLike(rec["search"])
      ? Array.from(rec["search"])
      : rec["search"];
    if (
      rec["schema"] === undefined &&
      Array.isArray(unpackedSearch) &&
      unpackedSearch.length === 2 &&
      typeof unpackedSearch[0] === "string" &&
      typeof unpackedSearch[1] === "string"
    ) {
      rec["schema"] = unpackedSearch[0];
      rec["search"] = unpackedSearch[1];
    }
    for (const k of ["schema", "search"] as const) {
      const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
      if (
        Array.isArray(kVal) &&
        kVal.length === 1 &&
        typeof kVal[0] === "string"
      ) {
        rec[k] = kVal[0];
      }
    }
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
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without field-level .default(...) so MCP tools/list exposes all properties
// and additionalProperties: false without pre-parse default clobbering.
export const ListTablesSchema = z
  .object({
    excludeSystemTables: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.) (default: true)",
      ),
    excludeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemTables"),
    includeSystemTables: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Include SpatiaLite system tables (inverted alias for excludeSystemTables)",
      ),
    includeSystem: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemTables"),
    limit: z
      .preprocess(
        coerceNullDecimalNumber,
        z.number().int().min(1).max(1000).optional(),
      )
      .describe("Maximum number of tables to return (default: 100)"),
    offset: z
      .preprocess(coerceNullDecimalNumber, z.number().int().min(0).optional())
      .describe("Offset for pagination (default: 0)"),
    search: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional search term or LIKE pattern to filter table names"),
    pattern: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    filter: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    like: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    query: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    name: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    table: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    tableName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    tbl: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for search"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema name to filter tables (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    db: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    alias: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
  })
  .strict();

export const ListTablesValidationSchema = z.preprocess(
  preprocessListTablesInput,
  ListTablesSchema.extend({
    excludeSystemTables: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
      .describe(
        "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.)",
      ),
    limit: z
      .preprocess(
        coerceNullDecimalNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of tables to return"),
    offset: z
      .preprocess(
        coerceNullDecimalNumber,
        z.number().int().min(0).optional().default(0),
      )
      .describe("Offset for pagination"),
  }).strict(),
);

export type DescribeTableInput = z.infer<typeof DescribeTableValidationSchema>;
export type DropTableInput = z.infer<typeof DropTableValidationSchema>;
export type ListTablesInput = z.infer<typeof ListTablesValidationSchema>;
