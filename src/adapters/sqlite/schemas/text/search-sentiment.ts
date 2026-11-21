/**
 * Text Sentiment Input Schema
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  DirectRegBooleanOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  regexDirectNullToUndefined,
} from "./regex.js";
import { coerceBoolean, coerceNumber } from "./search-helpers.js";
import {
  DirectSearchConditionsPostOptional,
  DirectSearchWhereClausePostField,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedDirectSearchRegistrationFields,
} from "./search-common-fields.js";
import {
  extractDirectSentimentDottedContext,
  INVALID_SENTIMENT_INPUT,
  preprocessSentimentDirectParams,
} from "./search-sentiment-direct-preprocess.js";
import { preprocessSentimentToolInput } from "./search-sentiment-preprocess.js";

export {
  extractDirectSentimentDottedContext,
  INVALID_SENTIMENT_INPUT,
  preprocessSentimentDirectParams,
};

/** Backward-compatible Code Mode alias preprocessor export. */
export const resolveSentimentAliases = preprocessSentimentToolInput;

const sentimentModeRefine = (data: {
  text?: string | undefined;
  table?: string | undefined;
  column?: string | undefined;
}): boolean => {
  const hasText = data.text !== undefined;
  const hasTable = data.table !== undefined && data.table.trim().length > 0;
  const hasColumn = data.column !== undefined && data.column.trim().length > 0;
  const hasAnyTableOrColumnArg =
    data.table !== undefined || data.column !== undefined;
  return (
    (hasText && !hasAnyTableOrColumnArg) || (!hasText && hasTable && hasColumn)
  );
};

const SENTIMENT_MODE_ERROR = {
  message: "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
  path: [] as (string | number)[],
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_sentiment`.
 * Pure `.strict()` `ZodObject` with all fields optional, zero `.default()`
 * pre-parse injectors, and zero domain refinements so `tools/list` emits full
 * JSON Schema properties and Direct MCP rejects mismatched JSON types cleanly.
 */
export const TextSentimentSchema = z
  .object({
    ...SharedDirectSearchRegistrationFields,
    column: DirectRegStringOptional.describe(
      "Column to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
    ),
    columnName: DirectRegStringOptional.describe("Alias for column"),
    column_name: DirectRegStringOptional.describe("Alias for column"),
    col: DirectRegStringOptional.describe("Alias for column"),
    field: DirectRegStringOptional.describe("Alias for column"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
    columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
    column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
    cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
    text: DirectRegStringOptional.describe(
      "Text to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both.",
    ),
    returnWords: DirectRegBooleanOptional.describe(
      "Return matched positive/negative words (default: false)",
    ),
    return_words: DirectRegBooleanOptional.describe("Alias for returnWords"),
    words: DirectRegBooleanOptional.describe("Alias for returnWords"),
    includeWords: DirectRegBooleanOptional.describe("Alias for returnWords"),
    include_words: DirectRegBooleanOptional.describe("Alias for returnWords"),
    matchedWords: DirectRegBooleanOptional.describe("Alias for returnWords"),
    matched_words: DirectRegBooleanOptional.describe("Alias for returnWords"),
  })
  .strict();

/**
 * Direct MCP post-preprocess strict canonical schema for `sqlite_text_sentiment`.
 * Accepts strict literal JSON types only (no string->number/boolean coercions).
 */
export const TextSentimentDirectPostPreprocessSchema = z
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
    schema: DirectRegStringOptional.describe(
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
        regexDirectNullToUndefined,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("Return matched positive/negative words"),
      ),
    conditions: DirectSearchConditionsPostOptional.describe(
      "Optional WHERE conditions",
    ),
    whereClause: DirectSearchWhereClausePostField,
    limit: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of rows to analyze (default: 100, max: 1000)"),
    offset: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(0).optional(),
      )
      .describe("Offset for pagination"),
  })
  .strict()
  .refine(sentimentModeRefine, SENTIMENT_MODE_ERROR);

/**
 * Code Mode post-preprocess strict canonical schema for `sqlite_text_sentiment`.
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
  .refine(sentimentModeRefine, SENTIMENT_MODE_ERROR);

/** Direct MCP handler validation schema for `sqlite_text_sentiment`. */
export const TextSentimentValidationSchema = buildValidatedPreprocessSchema(
  preprocessSentimentDirectParams,
  INVALID_SENTIMENT_INPUT,
  TextSentimentDirectPostPreprocessSchema,
);

/** Code Mode handler validation schema for `sqlite_text_sentiment`. */
export const TextSentimentCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSentimentToolInput,
    INVALID_SENTIMENT_INPUT,
    TextSentimentPostPreprocessSchema,
  );

export type TextSentimentInput = z.infer<typeof TextSentimentPostPreprocessSchema>;
