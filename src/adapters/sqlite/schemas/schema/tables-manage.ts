import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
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

export const DescribeTableSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapDescribeTableParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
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
      unwrapManageTableFields(rec, ["table", "tableName", "name", "schema"]);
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
  }),
);

export const DropTableSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapDropTableParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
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
      unwrapManageTableFields(rec, [
        "table",
        "tableName",
        "name",
        "ifExists",
        "schema",
      ]);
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
  }),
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

export const ListTablesSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapListTablesParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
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
      const isSetLike = (v: unknown): v is Iterable<unknown> =>
        v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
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

export type DescribeTableInput = z.infer<typeof DescribeTableSchema>;
export type DropTableInput = z.infer<typeof DropTableSchema>;
export type ListTablesInput = z.infer<typeof ListTablesSchema>;
