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
  preprocessDropIndexInput,
  preprocessGetIndexesInput,
} from "./indexes-preprocess.js";
import {
  INVALID_DROP_INDEX_INPUT,
  INVALID_GET_INDEXES_INPUT,
  preprocessDropIndexDirectParams,
  preprocessGetIndexesDirectParams,
} from "./indexes-direct-preprocess.js";

/**
 * Index entry for get_indexes
 */
const IndexEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean().optional(),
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
 * sqlite_drop_index output
 */
export const DropIndexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const GET_INDEXES_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["table", "tableName", "name", "tbl"],
    message: "Table name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

const DROP_INDEX_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["indexName", "name", "index"],
    message: "Index name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

const DROP_INDEX_MIN1_KEYS: ReadonlySet<string> = new Set(["indexName"]);

function rejectBlankGetIndexesIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(data, ctx, GET_INDEXES_STRING_CHECKS);
}

function rejectBlankDropIndexIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(
    data,
    ctx,
    DROP_INDEX_STRING_CHECKS,
    DROP_INDEX_MIN1_KEYS,
  );
}

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const GetIndexesSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Filter indexes by table name"),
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
      .describe(
        "Filter indexes by database schema (e.g., 'main', 'temp', or attached database)",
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
    excludeSystemIndexes: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system indexes and virtual-table shadow indexes (default: true)",
      ),
    excludeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Include SpatiaLite system indexes and virtual-table shadow indexes (inverted alias for excludeSystemIndexes)",
      ),
    includeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_get_indexes`. */
export const GetIndexesDirectPostPreprocessSchema = GetIndexesSchema.extend({
  excludeSystemIndexes: z
    .preprocess(nullToUndefined, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite system indexes and virtual-table shadow indexes",
    ),
})
  .strict()
  .superRefine(rejectBlankGetIndexesIdentifiers);

/** Direct MCP handler validation schema for `sqlite_get_indexes`. */
export const GetIndexesValidationSchema = buildValidatedPreprocessSchema(
  preprocessGetIndexesDirectParams,
  INVALID_GET_INDEXES_INPUT,
  GetIndexesDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_get_indexes`. */
export const GetIndexesCodeModePostPreprocessSchema = GetIndexesSchema.extend({
  excludeSystemIndexes: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite system indexes and virtual-table shadow indexes",
    ),
  excludeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for excludeSystemIndexes"),
  includeSystemIndexes: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe(
      "Include SpatiaLite system indexes and virtual-table shadow indexes (inverted alias for excludeSystemIndexes)",
    ),
  includeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemIndexes"),
}).strict();

/** Code Mode handler validation schema for `sqlite_get_indexes`. */
export const GetIndexesCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGetIndexesInput,
    INVALID_GET_INDEXES_INPUT,
    GetIndexesCodeModePostPreprocessSchema,
  );

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const DropIndexSchema = z
  .object({
    indexName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the index to drop"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    index: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    ifExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Add IF EXISTS clause (default: false)"),
    ignoreMissing: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for ifExists"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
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
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_drop_index`. */
export const DropIndexDirectPostPreprocessSchema = DropIndexSchema.extend({
  indexName: z
    .preprocess(
      shieldSymbolInput,
      z.string().min(1, "Index name cannot be empty"),
    )
    .describe("Name of the index to drop"),
  ifExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
})
  .strict()
  .superRefine(rejectBlankDropIndexIdentifiers);

/** Direct MCP handler validation schema for `sqlite_drop_index`. */
export const DropIndexValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropIndexDirectParams,
  INVALID_DROP_INDEX_INPUT,
  DropIndexDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_drop_index`. */
export const DropIndexCodeModePostPreprocessSchema = DropIndexSchema.extend({
  indexName: z
    .preprocess(
      shieldSymbolInput,
      z.string().min(1, "Index name cannot be empty"),
    )
    .describe("Name of the index to drop"),
  ifExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
  ignoreMissing: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for ifExists"),
}).strict();

/** Code Mode handler validation schema for `sqlite_drop_index`. */
export const DropIndexCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropIndexInput,
  INVALID_DROP_INDEX_INPUT,
  DropIndexCodeModePostPreprocessSchema,
);

export type GetIndexesInput = z.infer<typeof GetIndexesValidationSchema>;
export type DropIndexInput = z.infer<typeof DropIndexValidationSchema>;
