/* eslint-disable */
// @ts-nocheck
import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const FuzzyMatchResultSchema = z.object({
  value: z.string(),
  matchedToken: z.string().optional(),
  tokenDistance: z.number().optional(),
  distance: z.number(),
});

const PhoneticMatchResultSchema = z.object({
  value: z.string(),
  phoneticCode: z.string(),
  row: z.record(z.string(), z.unknown()).optional(),
});

const SentimentResultItemSchema = z.object({
  rowid: z.number().optional(),
  sentiment: z.string(),
  score: z.number(),
  confidence: z.string(),
  positiveCount: z.number(),
  negativeCount: z.number(),
  matchedPositive: z.array(z.string()).optional(),
  matchedNegative: z.array(z.string()).optional(),
});

export const TextNormalizeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.number(),
          normalized: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSplitOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.number(),
          parts: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextConcatOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextTrimOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextCaseOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSubstringOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSplitSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to split"),
  delimiter: z.string().describe("Delimiter string"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export const TextConcatSchema = z.object({
  table: z.string().describe("Table name"),
  columns: z.array(z.string()).describe("Columns to concatenate"),
  separator: z
    .string()
    .optional()
    .default("")
    .describe("Separator between values"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export const TextReplaceSchema = z.object({
  table: z.string().optional().default("").describe("Table name"),
  column: z.string().optional().default("").describe("Column to update"),
  tableName: z.string().optional().describe("Legacy alias for table"),
  columnName: z.string().optional().describe("Legacy alias for column"),
  search: z.string().optional().default("").describe("Text to search for"),
  replacement: z.string().optional().default("").describe("Replacement text"),
  searchPattern: z.string().optional().describe("Legacy alias for search"),
  replaceWith: z.string().optional().describe("Legacy alias for replacement"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const TextTrimSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to trim"),
  mode: z
    .string()
    .optional()
    .default("both")
    .describe("Trim mode: 'both', 'left', or 'right'"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export const TextCaseSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to transform"),
  mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export const TextSubstringSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to extract from"),
  start: z.preprocess(
    coerceNumber,
    z.number().optional().describe("Start position (1-indexed)"),
  ),
  length: z.preprocess(
    coerceNumber,
    z.number().optional().describe("Number of characters"),
  ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export const TextNormalizeSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to normalize"),
  mode: z
    .string()
    .describe(
      "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', or 'strip_accents'",
    ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
});

export type TextSplitInput = z.infer<typeof TextSplitSchema>;

export type TextConcatInput = z.infer<typeof TextConcatSchema>;

export type TextReplaceInput = z.infer<typeof TextReplaceSchema>;

export type TextTrimInput = z.infer<typeof TextTrimSchema>;

export type TextCaseInput = z.infer<typeof TextCaseSchema>;

export type TextSubstringInput = z.infer<typeof TextSubstringSchema>;

export type TextNormalizeInput = z.infer<typeof TextNormalizeSchema>;

