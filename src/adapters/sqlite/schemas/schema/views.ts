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
} from "./tables-preprocess.js";
import {
  preprocessCreateViewInput,
  preprocessDropViewInput,
} from "./views-preprocess.js";
import {
  INVALID_CREATE_VIEW_INPUT,
  INVALID_DROP_VIEW_INPUT,
  preprocessCreateViewDirectParams,
  preprocessDropViewDirectParams,
  preprocessListViewsDirectParams,
} from "./views-direct-preprocess.js";
import {
  ListViewsOutputSchema,
  ListViewsSchema,
  ListViewsDirectPostPreprocessSchema,
  ListViewsValidationSchema,
  ListViewsCodeModePostPreprocessSchema,
  ListViewsCodeModeValidationSchema,
  unwrapListViewsParams,
  type ListViewsInput,
} from "./views-list.js";

export {
  ListViewsOutputSchema,
  ListViewsSchema,
  ListViewsDirectPostPreprocessSchema,
  ListViewsValidationSchema,
  ListViewsCodeModePostPreprocessSchema,
  ListViewsCodeModeValidationSchema,
  preprocessCreateViewDirectParams,
  preprocessDropViewDirectParams,
  preprocessListViewsDirectParams,
  unwrapListViewsParams,
  type ListViewsInput,
};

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
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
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
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Whether to replace the view if it already exists (default: false)",
      ),
    orReplace: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for replace"),
    ifNotExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Whether to use IF NOT EXISTS when creating the view (default: false)",
      ),
    temporary: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Whether to create a temporary view (default: false)"),
    temp: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for temporary"),
  })
  .strict();

const CREATE_VIEW_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["viewName", "view", "name", "tableName", "table", "tbl"],
    message: "Invalid view name: View name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Invalid schema name: Schema name cannot be empty",
  },
  {
    keys: ["selectQuery", "query", "sql", "select"],
    message: "View definition cannot be empty",
  },
];

function rejectBlankCreateViewIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, CREATE_VIEW_STRING_CHECKS);
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_create_view`. */
export const CreateViewDirectPostPreprocessSchema = CreateViewSchema.extend({
  viewName: z
    .string()
    .min(1, "Invalid view name: View name cannot be empty")
    .describe("Name of the view"),
  selectQuery: z
    .string()
    .min(1, "View definition cannot be empty")
    .describe("SELECT query for view definition"),
  replace: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Whether to replace the view if it already exists"),
  ifNotExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Whether to use IF NOT EXISTS when creating the view"),
  temporary: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Whether to create a temporary view"),
})
  .strict()
  .superRefine(rejectBlankCreateViewIdentifiers);

/** Direct MCP handler validation schema for `sqlite_create_view`. */
export const CreateViewValidationSchema = buildValidatedPreprocessSchema(
  preprocessCreateViewDirectParams,
  INVALID_CREATE_VIEW_INPUT,
  CreateViewDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_create_view`. */
export const CreateViewCodeModePostPreprocessSchema = CreateViewSchema.extend({
  viewName: z.string().describe("Name of the view"),
  selectQuery: z.string().describe("SELECT query for view definition"),
  replace: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Whether to replace the view if it already exists"),
  orReplace: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for replace"),
  ifNotExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Whether to use IF NOT EXISTS when creating the view"),
  temporary: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Whether to create a temporary view"),
  temp: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for temporary"),
}).strict();

/** Code Mode handler validation schema for `sqlite_create_view`. */
export const CreateViewCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateViewInput,
    INVALID_CREATE_VIEW_INPUT,
    CreateViewCodeModePostPreprocessSchema,
  );

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const DropViewSchema = z
  .object({
    viewName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the view to drop"),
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
    ifExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Whether to use IF EXISTS to silently ignore missing views (default: false)",
      ),
    ignoreMissing: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for ifExists"),
  })
  .strict();

const DROP_VIEW_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["viewName", "view", "name", "tableName", "table", "tbl"],
    message: "Invalid view name: View name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Invalid schema name: Schema name cannot be empty",
  },
];

function rejectBlankDropViewIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, DROP_VIEW_STRING_CHECKS);
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_drop_view`. */
export const DropViewDirectPostPreprocessSchema = DropViewSchema.extend({
  viewName: z
    .string()
    .min(1, "Invalid view name: View name cannot be empty")
    .describe("Name of the view to drop"),
  ifExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Whether to use IF EXISTS to silently ignore missing views"),
})
  .strict()
  .superRefine(rejectBlankDropViewIdentifiers);

/** Direct MCP handler validation schema for `sqlite_drop_view`. */
export const DropViewValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropViewDirectParams,
  INVALID_DROP_VIEW_INPUT,
  DropViewDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_drop_view`. */
export const DropViewCodeModePostPreprocessSchema = DropViewSchema.extend({
  viewName: z.string().describe("Name of the view to drop"),
  ifExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Whether to use IF EXISTS to silently ignore missing views"),
  ignoreMissing: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for ifExists"),
}).strict();

/** Code Mode handler validation schema for `sqlite_drop_view`. */
export const DropViewCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropViewInput,
  INVALID_DROP_VIEW_INPUT,
  DropViewCodeModePostPreprocessSchema,
);

export type CreateViewInput = z.infer<typeof CreateViewValidationSchema>;
export type DropViewInput = z.infer<typeof DropViewValidationSchema>;
