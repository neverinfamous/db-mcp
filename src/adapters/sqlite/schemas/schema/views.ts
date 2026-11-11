import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  nullToUndefined,
} from "./tables-preprocess.js";
import {
  preprocessCreateViewInput,
  preprocessDropViewInput,
  preprocessListViewsInput,
} from "./views-preprocess.js";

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

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const CreateViewSchema = z
  .object({
    viewName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the view"),
    view: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for viewName"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for viewName"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for viewName"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for viewName"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for viewName"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    selectQuery: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("SELECT query for view definition"),
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for selectQuery"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for selectQuery"),
    select: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for selectQuery"),
    replace: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Whether to replace the view if it already exists (default: false)",
      ),
    orReplace: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for replace"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe(
        "Whether to use IF NOT EXISTS when creating the view (default: false)",
      ),
    temporary: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Whether to create a temporary view (default: false)"),
    temp: z
      .preprocess(coerceNullBoolean, z.boolean().optional())
      .describe("Alias for temporary"),
  })
  .strict();

export const CreateViewValidationSchema = z.preprocess(
  preprocessCreateViewInput,
  CreateViewSchema.extend({
    viewName: z.string().describe("Name of the view"),
    selectQuery: z.string().describe("SELECT query for view definition"),
    replace: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Whether to replace the view if it already exists"),
    ifNotExists: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Whether to use IF NOT EXISTS when creating the view"),
    temporary: z
      .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
      .describe("Whether to create a temporary view"),
  }).strict(),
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
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      return Object.is(num, -0) ? 0 : num;
    }
  }
  return val;
};

export const ListViewsSchema = z.preprocess(
  preprocessListViewsInput,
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
  preprocessDropViewInput,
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

export type CreateViewInput = z.infer<typeof CreateViewValidationSchema>;
export type ListViewsInput = z.infer<typeof ListViewsSchema>;
export type DropViewInput = z.infer<typeof DropViewSchema>;
