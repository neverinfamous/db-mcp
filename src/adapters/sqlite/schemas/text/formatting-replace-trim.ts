/**
 * Dual-Schema Definitions for `sqlite_text_replace` and `sqlite_text_trim`.
 *
 * Separates the top-level `.strict()` registration schemas (`TextReplaceSchema`,
 * `TextTrimSchema`) from preprocessing and strict post-preprocess validation
 * (`TextReplaceValidationSchema`, `TextTrimValidationSchema`) so MCP JSON Schema
 * exports expose every documented field and alias without erasure or default clobbering.
 */

import { z } from "zod";
import {
  TextConditionsOptional,
  TextStringOptional,
  TextStringOrArrayOptional,
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
} from "./formatting-split-concat.js";
import {
  buildTransformColumnPostField,
  buildTransformColumnRegistrationFields,
} from "./formatting-transforms.js";
import {
  coerceReplaceTrimConditionsReg,
  coerceReplaceTrimRegNumber,
  preprocessReplaceToolInput,
  preprocessTrimToolInput,
} from "./replace-trim-preprocess.js";

const TextReplaceTrimRegNumberOptional = z.preprocess(
  coerceReplaceTrimRegNumber,
  z.number().optional(),
);

const TextConditionRegItemSchema = z.looseObject({
  column: z
    .string()
    .optional()
    .describe("Column name or expression to apply the condition against"),
  operator: z
    .string()
    .optional()
    .describe("SQL operator to use for the condition"),
  value: z
    .unknown()
    .optional()
    .describe("Value to compare against. Use arrays for IN/NOT IN operators"),
  isExpression: z
    .boolean()
    .optional()
    .describe(
      "If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted",
    ),
});

const TextReplaceTrimConditionsRegOptional = z.preprocess(
  coerceReplaceTrimConditionsReg,
  z
    .union([
      z.array(TextConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

const sharedReplaceTrimTableAndWhereRegistrationFields = {
  table: TextStringOptional.describe("Table name"),
  tableName: TextStringOptional.describe("Legacy alias for table"),
  table_name: TextStringOptional.describe("Alias for table"),
  name: TextStringOptional.describe("Alias for table"),
  tbl: TextStringOptional.describe("Alias for table"),
  schema: TextStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: TextStringOptional.describe("Alias for schema"),
  db: TextStringOptional.describe("Alias for schema"),
  alias: TextStringOptional.describe("Alias for schema"),
  column_name: TextStringOptional.describe("Alias for column"),
  column_names: TextStringOrArrayOptional.describe("Alias for column"),
  conditions: TextReplaceTrimConditionsRegOptional.describe(
    "Optional WHERE conditions",
  ),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: TextStringOptional.describe("Deprecated: Use conditions instead"),
  where_clause: TextStringOptional.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_replace`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextReplaceSchema = z
  .object({
    ...sharedReplaceTrimTableAndWhereRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to update"),
    search: TextStringOptional.describe("Text to search for"),
    searchPattern: TextStringOptional.describe("Legacy alias for search"),
    search_pattern: TextStringOptional.describe("Alias for search"),
    find: TextStringOptional.describe("Alias for search"),
    from: TextStringOptional.describe("Alias for search"),
    oldText: TextStringOptional.describe("Alias for search"),
    old_text: TextStringOptional.describe("Alias for search"),
    replacement: TextStringOptional.describe("Replacement text"),
    replaceWith: TextStringOptional.describe("Legacy alias for replacement"),
    replace_with: TextStringOptional.describe("Alias for replacement"),
    replace: TextStringOptional.describe("Alias for replacement"),
    with: TextStringOptional.describe("Alias for replacement"),
    newText: TextStringOptional.describe("Alias for replacement"),
    new_text: TextStringOptional.describe("Alias for replacement"),
    to: TextStringOptional.describe("Alias for replacement"),
    value: TextStringOptional.describe("Alias for replacement"),
    expectedVersion: TextReplaceTrimRegNumberOptional.describe(
      "Expected row version for optimistic concurrency control",
    ),
    expected_version: TextReplaceTrimRegNumberOptional.describe(
      "Alias for expectedVersion",
    ),
    version: TextReplaceTrimRegNumberOptional.describe(
      "Alias for expectedVersion",
    ),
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

export const TextReplaceValidationSchema = z.preprocess(
  preprocessReplaceToolInput,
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
    ...sharedReplaceTrimTableAndWhereRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to trim"),
    mode: TextStringOptional.describe(
      "Trim mode: 'both', 'left', or 'right' (default: 'both')",
    ),
    trimMode: TextStringOptional.describe("Alias for mode"),
    trim_mode: TextStringOptional.describe("Alias for mode"),
    side: TextStringOptional.describe("Alias for mode"),
    direction: TextStringOptional.describe("Alias for mode"),
    type: TextStringOptional.describe("Alias for mode"),
    characters: TextStringOptional.describe(
      "Characters to remove (default: whitespace)",
    ),
    chars: TextStringOptional.describe("Alias for characters"),
    char: TextStringOptional.describe("Alias for characters"),
    trimChars: TextStringOptional.describe("Alias for characters"),
    trim_chars: TextStringOptional.describe("Alias for characters"),
    limit: TextReplaceTrimRegNumberOptional.describe(
      "Maximum number of rows to return",
    ),
    maxResults: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    max_results: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    maxRows: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    max_rows: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    topK: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    top_k: TextReplaceTrimRegNumberOptional.describe("Alias for limit"),
    offset: TextReplaceTrimRegNumberOptional.describe("Offset for pagination"),
    skip: TextReplaceTrimRegNumberOptional.describe("Alias for offset"),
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

export const TextTrimValidationSchema = z.preprocess(
  preprocessTrimToolInput,
  TextTrimPostPreprocessSchema,
);

export type TextReplaceInput = z.infer<typeof TextReplacePostPreprocessSchema>;
export type TextTrimInput = z.infer<typeof TextTrimPostPreprocessSchema>;
