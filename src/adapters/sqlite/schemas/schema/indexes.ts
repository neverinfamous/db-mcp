import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  isBlankIdentifierValue,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceNullBoolean,
  nullToUndefined,
} from "./tables-preprocess.js";
import {
  coerceColumns,
  coerceNullColumns,
  preprocessCreateIndexInput,
  preprocessDropIndexInput,
  preprocessGetIndexesInput,
} from "./indexes-preprocess.js";
import {
  INVALID_CREATE_INDEX_INPUT,
  preprocessCreateIndexDirectParams,
  preprocessDropIndexDirectParams,
  preprocessGetIndexesDirectParams,
} from "./indexes-direct-preprocess.js";

export {
  preprocessCreateIndexDirectParams,
  preprocessCreateIndexInput,
  preprocessDropIndexDirectParams,
  preprocessDropIndexInput,
  preprocessGetIndexesDirectParams,
  preprocessGetIndexesInput,
};

export {
  DropIndexCodeModePostPreprocessSchema,
  DropIndexCodeModeValidationSchema,
  DropIndexDirectPostPreprocessSchema,
  DropIndexOutputSchema,
  DropIndexSchema,
  DropIndexValidationSchema,
  GetIndexesCodeModePostPreprocessSchema,
  GetIndexesCodeModeValidationSchema,
  GetIndexesDirectPostPreprocessSchema,
  GetIndexesOutputSchema,
  GetIndexesSchema,
  GetIndexesValidationSchema,
  type DropIndexInput,
  type GetIndexesInput,
} from "./indexes-get-drop.js";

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

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const CreateIndexSchema = z
  .object({
    indexName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the index to create"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    index: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for indexName"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table to create the index on"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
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
    columns: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Columns or expressions to index"),
    cols: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    column: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    col: z
      .preprocess(nullToUndefined, z.array(z.string()).optional())
      .describe("Alias for columns"),
    unique: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Create a UNIQUE index (default: false)"),
    ifNotExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Add IF NOT EXISTS clause (default: true)"),
    condition: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional WHERE condition for partial indexes"),
    where: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    whereClause: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    filter: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
    conditions: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for condition"),
  })
  .strict();

const CREATE_INDEX_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["indexName", "name", "index"],
    message: "Index name cannot be empty",
  },
  {
    keys: ["table", "tableName", "tbl"],
    message: "Table name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
  {
    keys: ["condition", "where", "whereClause", "filter", "conditions"],
    message: "Where condition cannot be empty",
  },
];

const CREATE_INDEX_COLUMN_KEYS = ["columns", "cols", "column", "col"] as const;
const CREATE_INDEX_MIN1_KEYS: ReadonlySet<string> = new Set([
  "indexName",
  "table",
]);

function rejectBlankCreateIndexIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(
    data,
    ctx,
    CREATE_INDEX_STRING_CHECKS,
    CREATE_INDEX_MIN1_KEYS,
  );
  for (const k of CREATE_INDEX_COLUMN_KEYS) {
    const val = data[k];
    if (!Array.isArray(val)) continue;
    if (val.length === 0) {
      if (k !== "columns") {
        ctx.addIssue({
          code: "custom",
          path: [k],
          message: "At least one column is required to create an index",
        });
      }
      continue;
    }
    for (let i = 0; i < val.length; i++) {
      if (isBlankIdentifierValue(val[i])) {
        ctx.addIssue({
          code: "custom",
          path: [k, i],
          message: "Index column name cannot be empty",
        });
      }
    }
  }
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_create_index`. */
export const CreateIndexDirectPostPreprocessSchema = CreateIndexSchema.extend({
  indexName: z
    .string()
    .min(1, "Index name cannot be empty")
    .describe("Name of the index to create"),
  table: z
    .string()
    .min(1, "Table name cannot be empty")
    .describe("Table to create the index on"),
  columns: z
    .array(z.string())
    .min(1, "At least one column is required to create an index")
    .describe("Columns or expressions to index"),
  unique: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Create a UNIQUE index"),
  ifNotExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(true))
    .describe("Add IF NOT EXISTS clause"),
})
  .strict()
  .superRefine(rejectBlankCreateIndexIdentifiers);

/** Direct MCP handler validation schema for `sqlite_create_index`. */
export const CreateIndexValidationSchema = buildValidatedPreprocessSchema(
  preprocessCreateIndexDirectParams,
  INVALID_CREATE_INDEX_INPUT,
  CreateIndexDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_create_index`. */
export const CreateIndexCodeModePostPreprocessSchema = CreateIndexSchema.extend({
  indexName: z.string().describe("Name of the index to create"),
  table: z.string().describe("Table to create the index on"),
  columns: z
    .preprocess(
      coerceColumns,
      z
        .array(z.string())
        .min(1, "At least one column is required to create an index"),
    )
    .describe("Columns or expressions to index"),
  cols: z
    .preprocess(coerceNullColumns, z.array(z.string()).optional())
    .describe("Alias for columns"),
  column: z
    .preprocess(coerceNullColumns, z.array(z.string()).optional())
    .describe("Alias for columns"),
  col: z
    .preprocess(coerceNullColumns, z.array(z.string()).optional())
    .describe("Alias for columns"),
  unique: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Create a UNIQUE index"),
  ifNotExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
    .describe("Add IF NOT EXISTS clause"),
})
  .strict()
  .superRefine(rejectBlankCreateIndexIdentifiers);

/** Code Mode handler validation schema for `sqlite_create_index`. */
export const CreateIndexCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateIndexInput,
    INVALID_CREATE_INDEX_INPUT,
    CreateIndexCodeModePostPreprocessSchema,
  );

export type CreateIndexInput = z.infer<typeof CreateIndexValidationSchema>;
