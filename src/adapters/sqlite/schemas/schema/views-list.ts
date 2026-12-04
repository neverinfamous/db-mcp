import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  isBlankIdentifierValue,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceNullDecimalNumber } from "./tables-manage.js";
import {
  coerceNullBoolean,
  nullToUndefined,
} from "./tables-preprocess.js";
import {
  INVALID_LIST_VIEWS_INPUT,
  preprocessListViewsDirectParams,
} from "./views-direct-preprocess.js";
import {
  preprocessListViewsInput,
  unwrapListViewsParams,
} from "./views-list-preprocess.js";

export { unwrapListViewsParams };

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

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const ListViewsSchema = z
  .object({
    pattern: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional LIKE pattern to filter views"),
    filter: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    like: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    search: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    view: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    viewName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for pattern"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema name to filter views (e.g., 'main', 'temp', or attached database alias)",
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
    excludeSystemViews: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite and SQLite system views (default: true). Set to false to include all views.",
      ),
    excludeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for excludeSystemViews"),
    excludeSystemTables: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for excludeSystemViews"),
    includeSystemViews: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Include SpatiaLite and SQLite system views (inverted alias for excludeSystemViews)",
      ),
    includeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for excludeSystemViews"),
    includeSystemTables: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for excludeSystemViews"),
    limit: z
      .preprocess(nullToUndefined, z.number().int().min(1).max(1000).optional())
      .describe("Maximum number of views to return (default: 100)"),
    offset: z
      .preprocess(nullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination (default: 0)"),
  })
  .strict();

const LIST_VIEWS_PATTERN_ALIASES = [
  "filter",
  "like",
  "query",
  "search",
  "name",
  "view",
  "viewName",
  "table",
  "tableName",
  "tbl",
] as const;

const LIST_VIEWS_SCHEMA_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Invalid schema name: Schema name cannot be empty",
  },
];

function rejectBlankListViewsIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, LIST_VIEWS_SCHEMA_CHECKS);
  if (
    isBlankIdentifierValue(data["pattern"]) &&
    LIST_VIEWS_PATTERN_ALIASES.some((k) => data[k] !== undefined)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["pattern"],
      message: "Pattern cannot be empty when a pattern alias is provided",
    });
  }
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_list_views`. */
export const ListViewsDirectPostPreprocessSchema = ListViewsSchema.extend({
  excludeSystemViews: z
    .preprocess(nullToUndefined, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite and SQLite system views (default: true). Set to false to include all views.",
    ),
  limit: z
    .preprocess(
      nullToUndefined,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of views to return"),
  offset: z
    .preprocess(nullToUndefined, z.number().int().min(0).optional().default(0))
    .describe("Offset for pagination"),
})
  .strict()
  .superRefine(rejectBlankListViewsIdentifiers);

/** Direct MCP handler validation schema for `sqlite_list_views`. */
export const ListViewsValidationSchema = buildValidatedPreprocessSchema(
  preprocessListViewsDirectParams,
  INVALID_LIST_VIEWS_INPUT,
  ListViewsDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_list_views`. */
export const ListViewsCodeModePostPreprocessSchema = ListViewsSchema.extend({
  excludeSystemViews: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite and SQLite system views (default: true). Set to false to include all views.",
    ),
  excludeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for excludeSystemViews"),
  excludeSystemTables: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for excludeSystemViews"),
  includeSystemViews: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe(
      "Include SpatiaLite and SQLite system views (inverted alias for excludeSystemViews)",
    ),
  includeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemViews"),
  includeSystemTables: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemViews"),
  limit: z
    .preprocess(
      coerceNullDecimalNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of views to return"),
  offset: z
    .preprocess(
      coerceNullDecimalNumber,
      z.number().int().min(0).optional().default(0),
    )
    .describe("Offset for pagination"),
}).strict();

/** Code Mode handler validation schema for `sqlite_list_views`. */
export const ListViewsCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessListViewsInput,
  INVALID_LIST_VIEWS_INPUT,
  ListViewsCodeModePostPreprocessSchema,
);

export type ListViewsInput = z.infer<typeof ListViewsValidationSchema>;
