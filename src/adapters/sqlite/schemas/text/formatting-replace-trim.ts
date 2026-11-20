/**
 * Dual-Schema Definitions for `sqlite_text_replace` and `sqlite_text_trim`.
 *
 * Separates the top-level `.strict()` Direct MCP registration schemas
 * (`TextReplaceSchema`, `TextTrimSchema`) from cycle-free Direct MCP and
 * Code Mode preprocessing + strict post-preprocess validation so MCP JSON Schema
 * exports expose every documented field and alias without erasure or default clobbering.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  TextConditionsOptional,
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
} from "./formatting-split-concat.js";
import { buildTransformColumnPostField } from "./formatting-transforms.js";
import {
  DirectRegConditionsOptional,
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
} from "./regex.js";
import {
  INVALID_REPLACE_TRIM_INPUT,
  preprocessReplaceDirectParams,
  preprocessTrimDirectParams,
} from "./replace-trim-direct-preprocess.js";
import {
  preprocessReplaceToolInput,
  preprocessTrimToolInput,
} from "./replace-trim-preprocess.js";

const sharedDirectReplaceTrimRegistrationFields = {
  table: DirectRegStringOptional.describe("Table name"),
  tableName: DirectRegStringOptional.describe("Legacy alias for table"),
  table_name: DirectRegStringOptional.describe("Alias for table"),
  name: DirectRegStringOptional.describe("Alias for table"),
  tbl: DirectRegStringOptional.describe("Alias for table"),
  schema: DirectRegStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: DirectRegStringOptional.describe("Alias for schema"),
  db: DirectRegStringOptional.describe("Alias for schema"),
  alias: DirectRegStringOptional.describe("Alias for schema"),
  column_name: DirectRegStringOptional.describe("Alias for column"),
  column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
  conditions: DirectRegConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectRegStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where_clause: DirectRegStringOptional.describe("Alias for whereClause"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

function buildDirectColumnRegistrationFields(columnDescription: string): {
  column: typeof DirectRegStringOptional;
  columnName: typeof DirectRegStringOptional;
  col: typeof DirectRegStringOptional;
  field: typeof DirectRegStringOptional;
  columns: typeof DirectRegStringOrArrayOptional;
  columnNames: typeof DirectRegStringOrArrayOptional;
  cols: typeof DirectRegStringOrArrayOptional;
  fields: typeof DirectRegStringOrArrayOptional;
} {
  return {
    column: DirectRegStringOptional.describe(columnDescription),
    columnName: DirectRegStringOptional.describe("Legacy alias for column"),
    col: DirectRegStringOptional.describe("Alias for column"),
    field: DirectRegStringOptional.describe("Alias for column"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
    columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
    cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
  };
}

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_replace`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextReplaceSchema = z
  .object({
    ...sharedDirectReplaceTrimRegistrationFields,
    ...buildDirectColumnRegistrationFields("Column to update"),
    search: DirectRegStringOptional.describe("Text to search for"),
    searchPattern: DirectRegStringOptional.describe("Legacy alias for search"),
    search_pattern: DirectRegStringOptional.describe("Alias for search"),
    find: DirectRegStringOptional.describe("Alias for search"),
    from: DirectRegStringOptional.describe("Alias for search"),
    oldText: DirectRegStringOptional.describe("Alias for search"),
    old_text: DirectRegStringOptional.describe("Alias for search"),
    replacement: DirectRegStringOptional.describe("Replacement text"),
    replaceWith: DirectRegStringOptional.describe(
      "Legacy alias for replacement",
    ),
    replace_with: DirectRegStringOptional.describe("Alias for replacement"),
    replace: DirectRegStringOptional.describe("Alias for replacement"),
    with: DirectRegStringOptional.describe("Alias for replacement"),
    newText: DirectRegStringOptional.describe("Alias for replacement"),
    new_text: DirectRegStringOptional.describe("Alias for replacement"),
    to: DirectRegStringOptional.describe("Alias for replacement"),
    value: DirectRegStringOptional.describe("Alias for replacement"),
    expectedVersion: DirectRegNumberOptional.describe(
      "Expected row version for optimistic concurrency control",
    ),
    expected_version: DirectRegNumberOptional.describe(
      "Alias for expectedVersion",
    ),
    version: DirectRegNumberOptional.describe("Alias for expectedVersion"),
  })
  .strict();

export const TextReplaceDirectPostPreprocessSchema = z
  .object({
    table: sharedSplitConcatPostFields.table,
    column: buildTransformColumnPostField("Column to update"),
    schema: sharedSplitConcatPostFields.schema,
    search: z
      .string()
      .min(1, "Search string is required")
      .max(1000)
      .describe("Text to search for"),
    replacement: z.string().max(10000).describe("Replacement text"),
    conditions: z
      .preprocess(
        (v) => (v === null ? undefined : normalizeConditions(v)),
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .refine((w) => w.trim().length > 0, {
            message: "WHERE clause cannot be empty",
          })
          .optional(),
      )
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z
      .preprocess(
        nullToUndefined,
        z
          .number()
          .int()
          .refine(
            (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
            {
              message:
                "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
            },
          )
          .optional(),
      )
      .describe("Expected row version for optimistic concurrency control"),
  })
  .strict();

export const TextReplacePostPreprocessSchema = z
  .object({
    table: sharedSplitConcatPostFields.table,
    column: buildTransformColumnPostField("Column to update"),
    schema: sharedSplitConcatPostFields.schema,
    search: z
      .string()
      .min(1, "Search string is required")
      .max(1000)
      .describe("Text to search for"),
    replacement: z.string().max(10000).describe("Replacement text"),
    conditions: TextConditionsOptional.describe("Optional WHERE conditions"),
    whereClause: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .refine((w) => w.trim().length > 0, {
            message: "WHERE clause cannot be empty",
          })
          .optional(),
      )
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z
      .preprocess(
        coerceNumber,
        z
          .number()
          .int()
          .refine(
            (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
            {
              message:
                "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
            },
          )
          .optional(),
      )
      .describe("Expected row version for optimistic concurrency control"),
  })
  .strict();

export const TextReplaceValidationSchema = buildValidatedPreprocessSchema(
  preprocessReplaceDirectParams,
  INVALID_REPLACE_TRIM_INPUT,
  TextReplaceDirectPostPreprocessSchema,
);

export const TextReplaceCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessReplaceToolInput,
    INVALID_REPLACE_TRIM_INPUT,
    TextReplacePostPreprocessSchema,
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_trim`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextTrimSchema = z
  .object({
    ...sharedDirectReplaceTrimRegistrationFields,
    limit: DirectRegNumberOptional.describe("Maximum number of rows to return"),
    maxResults: DirectRegNumberOptional.describe("Alias for limit"),
    max_results: DirectRegNumberOptional.describe("Alias for limit"),
    maxRows: DirectRegNumberOptional.describe("Alias for limit"),
    max_rows: DirectRegNumberOptional.describe("Alias for limit"),
    topK: DirectRegNumberOptional.describe("Alias for limit"),
    top_k: DirectRegNumberOptional.describe("Alias for limit"),
    offset: DirectRegNumberOptional.describe("Offset for pagination"),
    skip: DirectRegNumberOptional.describe("Alias for offset"),
    ...buildDirectColumnRegistrationFields("Column to trim"),
    mode: DirectRegStringOptional.describe(
      "Trim mode: 'both', 'left', or 'right' (default: 'both')",
    ),
    trimMode: DirectRegStringOptional.describe("Alias for mode"),
    trim_mode: DirectRegStringOptional.describe("Alias for mode"),
    side: DirectRegStringOptional.describe("Alias for mode"),
    direction: DirectRegStringOptional.describe("Alias for mode"),
    type: DirectRegStringOptional.describe("Alias for mode"),
    characters: DirectRegStringOptional.describe(
      "Characters to remove (default: whitespace)",
    ),
    chars: DirectRegStringOptional.describe("Alias for characters"),
    char: DirectRegStringOptional.describe("Alias for characters"),
    trimChars: DirectRegStringOptional.describe("Alias for characters"),
    trim_chars: DirectRegStringOptional.describe("Alias for characters"),
  })
  .strict();

export const TextTrimDirectPostPreprocessSchema = z
  .object({
    table: sharedSplitConcatPostFields.table,
    schema: sharedSplitConcatPostFields.schema,
    conditions: TextReplaceDirectPostPreprocessSchema.shape.conditions,
    whereClause: sharedSplitConcatPostFields.whereClause,
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().min(1).max(10000).optional().default(100),
      )
      .describe("Maximum number of rows to return"),
    offset: z
      .preprocess(nullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    column: buildTransformColumnPostField("Column to trim"),
    mode: z
      .preprocess(nullToUndefined, z.string().optional().default("both"))
      .describe("Trim mode: 'both', 'left', or 'right'"),
    characters: z
      .preprocess(nullToUndefined, z.string().max(1000).optional())
      .describe("Characters to remove (default: whitespace)"),
  })
  .strict();

export const TextTrimPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to trim"),
    mode: z
      .preprocess(nullToUndefined, z.string().optional().default("both"))
      .describe("Trim mode: 'both', 'left', or 'right'"),
    characters: z
      .preprocess(nullToUndefined, z.string().max(1000).optional())
      .describe("Characters to remove (default: whitespace)"),
  })
  .strict();

export const TextTrimValidationSchema = buildValidatedPreprocessSchema(
  preprocessTrimDirectParams,
  INVALID_REPLACE_TRIM_INPUT,
  TextTrimDirectPostPreprocessSchema,
);

export const TextTrimCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessTrimToolInput,
  INVALID_REPLACE_TRIM_INPUT,
  TextTrimPostPreprocessSchema,
);

export type TextReplaceInput = z.infer<typeof TextReplacePostPreprocessSchema>;
export type TextTrimInput = z.infer<typeof TextTrimPostPreprocessSchema>;
