import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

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

/**
 * sqlite_drop_view output
 */
export const DropViewOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    warning: z.string().optional(),
    brokenDependents: z.array(z.string()).optional(),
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

export const CreateViewSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      view: "viewName",
      view_name: "viewName",
      name: "viewName",
      tableName: "viewName",
      table_name: "viewName",
      table: "viewName",
      tbl: "viewName",
      query: "selectQuery",
      sql: "selectQuery",
      select: "selectQuery",
      select_query: "selectQuery",
      temp: "temporary",
      orReplace: "replace",
      or_replace: "replace",
      if_not_exists: "ifNotExists",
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
        "view",
        "name",
        "tableName",
        "table",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "query",
        "sql",
        "select",
        "replace",
        "orReplace",
        "ifNotExists",
        "temporary",
        "temp",
      ]);
      return rec;
    }
    return resolved;
  },
  z.object({
    viewName: z.string().describe("Name of the view"),
    view: z.string().optional().describe("Alias for viewName"),
    name: z.string().optional().describe("Alias for viewName"),
    tableName: z.string().optional().describe("Alias for viewName"),
    table: z.string().optional().describe("Alias for viewName"),
    schema: z
      .string()
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z.string().optional().describe("Alias for schema"),
    db: z.string().optional().describe("Alias for schema"),
    alias: z.string().optional().describe("Alias for schema"),
    selectQuery: z.string().describe("SELECT query for view definition"),
    query: z.string().optional().describe("Alias for selectQuery"),
    sql: z.string().optional().describe("Alias for selectQuery"),
    select: z.string().optional().describe("Alias for selectQuery"),
    replace: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to replace the view if it already exists"),
    orReplace: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for replace"),
    ifNotExists: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to use IF NOT EXISTS when creating the view"),
    temporary: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to create a temporary view"),
    temp: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for temporary"),
  }),
);

const coerceDecimalNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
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
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      return Object.is(num, -0) ? 0 : num;
    }
  }
  return val;
};

export const ListViewsSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      filter: "pattern",
      like: "pattern",
      query: "pattern",
      search: "pattern",
      name: "pattern",
      view: "pattern",
      viewName: "pattern",
      view_name: "pattern",
      table: "pattern",
      tableName: "pattern",
      table_name: "pattern",
      tbl: "pattern",
      where: "pattern",
      whereClause: "pattern",
      excludeSystem: "excludeSystemViews",
      excludeSystemTables: "excludeSystemViews",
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
        "pattern",
        "filter",
        "like",
        "query",
        "search",
        "name",
        "view",
        "viewName",
        "view_name",
        "table",
        "tableName",
        "tbl",
        "where",
        "whereClause",
        "schema",
        "database",
        "db",
        "alias",
        "excludeSystemViews",
        "excludeSystem",
        "excludeSystemTables",
        "includeSystemViews",
        "includeSystem",
        "includeSystemTables",
        "limit",
        "offset",
      ]);
      if (rec["excludeSystemViews"] === undefined) {
        const inc =
          rec["includeSystemViews"] ??
          rec["includeSystem"] ??
          rec["includeSystemTables"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          rec["excludeSystemViews"] =
            typeof coerced === "boolean" ? !coerced : coerced;
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    pattern: z
      .string()
      .optional()
      .describe("Optional LIKE pattern to filter views"),
    filter: z.string().optional().describe("Alias for pattern"),
    like: z.string().optional().describe("Alias for pattern"),
    query: z.string().optional().describe("Alias for pattern"),
    search: z.string().optional().describe("Alias for pattern"),
    name: z.string().optional().describe("Alias for pattern"),
    view: z.string().optional().describe("Alias for pattern"),
    viewName: z.string().optional().describe("Alias for pattern"),
    schema: z
      .string()
      .optional()
      .describe(
        "Optional database schema name to filter views (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z.string().optional().describe("Alias for schema"),
    db: z.string().optional().describe("Alias for schema"),
    alias: z.string().optional().describe("Alias for schema"),
    excludeSystemViews: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Exclude SpatiaLite and SQLite system views (default: true). Set to false to include all views.",
        ),
    ),
    excludeSystem: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemViews"),
    limit: z.preprocess(
      coerceDecimalNumber,
      z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .default(100)
        .describe("Maximum number of views to return"),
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
  }),
);

export const DropViewSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      view: "viewName",
      view_name: "viewName",
      name: "viewName",
      tableName: "viewName",
      table_name: "viewName",
      table: "viewName",
      tbl: "viewName",
      database: "schema",
      db: "schema",
      alias: "schema",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
      ignore_missing: "ifExists",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "view",
        "name",
        "tableName",
        "table",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "ifExists",
        "ignoreMissing",
      ]);
      return rec;
    }
    return resolved;
  },
  z.object({
    viewName: z.string().describe("Name of the view to drop"),
    view: z.string().optional().describe("Alias for viewName"),
    name: z.string().optional().describe("Alias for viewName"),
    tableName: z.string().optional().describe("Alias for viewName"),
    table: z.string().optional().describe("Alias for viewName"),
    schema: z
      .string()
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z.string().optional().describe("Alias for schema"),
    db: z.string().optional().describe("Alias for schema"),
    alias: z.string().optional().describe("Alias for schema"),
    ifExists: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to use IF EXISTS to silently ignore missing views"),
    ignoreMissing: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Alias for ifExists"),
  }),
);

export type CreateViewInput = z.infer<typeof CreateViewSchema>;
export type ListViewsInput = z.infer<typeof ListViewsSchema>;
export type DropViewInput = z.infer<typeof DropViewSchema>;
