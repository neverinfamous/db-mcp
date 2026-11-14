/**
 * Text Sentiment Input Schema
 */

import { z } from "zod";
import { coerceBoolean, coerceNumber, nullToUndefined } from "./search-helpers.js";
import {
  SearchColumnListOptional,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedSearchRegistrationFields,
} from "./search-common-fields.js";
import { preprocessSentimentToolInput } from "./search-sentiment-preprocess.js";

const SearchBooleanOptional = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

export const resolveSentimentAliases = preprocessSentimentToolInput;

/**
 * MCP registration schema for `sqlite_text_sentiment`.
 * Pure `.strict()` `ZodObject` with all fields optional and zero `.default()`
 * pre-parse injectors so JSON Schema generation and alias handling stay intact.
 */
export const TextSentimentSchema = z
  .object({
    ...SharedSearchRegistrationFields,
    column: SearchStringOptional.describe(
      "Column to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
    ),
    columnName: SearchStringOptional.describe("Alias for column"),
    column_name: SearchStringOptional.describe("Alias for column"),
    col: SearchStringOptional.describe("Alias for column"),
    field: SearchStringOptional.describe("Alias for column"),
    columns: SearchColumnListOptional.describe("Alias for column"),
    columnNames: SearchColumnListOptional.describe("Alias for column"),
    column_names: SearchColumnListOptional.describe("Alias for column"),
    cols: SearchColumnListOptional.describe("Alias for column"),
    fields: SearchColumnListOptional.describe("Alias for column"),
    text: SearchStringOptional.describe(
      "Text to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
    ),
    returnWords: SearchBooleanOptional.describe(
      "Return matched positive/negative words (default: false)",
    ),
    return_words: SearchBooleanOptional.describe("Alias for returnWords"),
    words: SearchBooleanOptional.describe("Alias for returnWords"),
    includeWords: SearchBooleanOptional.describe("Alias for returnWords"),
    include_words: SearchBooleanOptional.describe("Alias for returnWords"),
    matchedWords: SearchBooleanOptional.describe("Alias for returnWords"),
    matched_words: SearchBooleanOptional.describe("Alias for returnWords"),
  })
  .strict();

/**
 * Post-preprocess strict canonical schema for `sqlite_text_sentiment`.
 */
export const TextSentimentPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .optional()
      .describe(
        "Table name. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
      ),
    column: z
      .string()
      .optional()
      .describe(
        "Column to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
      ),
    schema: SearchStringOptional.describe(
      "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
    ),
    text: z
      .string()
      .max(10000, "Text is too long for sentiment analysis")
      .optional()
      .describe(
        "Text to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
      ),
    returnWords: z
      .preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("Return matched positive/negative words"),
      ),
    conditions: SearchConditionsOptional.describe("Optional WHERE conditions"),
    whereClause: SearchWhereClausePostField,
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of rows to analyze (default: 100, max: 1000)"),
    offset: SearchOffsetOptional.describe("Offset for pagination"),
  })
  .strict()
  .refine(
    (data) => {
      const hasText = data.text !== undefined;
      const hasTable = data.table !== undefined && data.table.trim().length > 0;
      const hasColumn =
        data.column !== undefined && data.column.trim().length > 0;
      const hasAnyTableOrColumnArg =
        data.table !== undefined || data.column !== undefined;
      return (
        (hasText && !hasAnyTableOrColumnArg) ||
        (!hasText && hasTable && hasColumn)
      );
    },
    {
      message:
        "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
      path: [],
    },
  );

/**
 * Full runtime validation schema for `sqlite_text_sentiment`.
 */
export const TextSentimentValidationSchema = z.preprocess(
  preprocessSentimentToolInput,
  TextSentimentPostPreprocessSchema,
);

export type TextSentimentInput = z.infer<typeof TextSentimentPostPreprocessSchema>;
