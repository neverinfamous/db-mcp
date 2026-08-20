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

export const RegexMatchOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    matches: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const RegexReplaceOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const RegexExtractSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to extract from"),
  pattern: z.string().max(200).describe("Regular expression pattern"),
  groupIndex: z.preprocess(
    coerceNumber,
    z.number().optional().default(0).describe("Capture group index"),
  ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().max(1000).optional().default(100),
  ),
});

export const RegexMatchSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to match"),
  pattern: z.string().max(200).describe("Regular expression pattern"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().max(1000).optional().default(100),
  ),
});

export type RegexExtractInput = z.infer<typeof RegexExtractSchema>;

export type RegexMatchInput = z.infer<typeof RegexMatchSchema>;

