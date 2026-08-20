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

export const TextValidateOutputSchema = z
  .object({
    success: z.boolean(),
    totalRows: z.number().optional(),
    validCount: z.number().optional(),
    invalidCount: z.number().optional(),
    invalidRows: z
      .array(
        z.object({
          value: z.string().nullable(),
          rowid: z.number().optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextValidateSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to validate"),
  pattern: z
    .string()
    .describe(
      "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
    ),
  customPattern: z
    .string()
    .max(200)
    .optional()
    .describe("Custom regex (required if pattern=custom)"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().optional().default(100)),
  maxInvalid: z.preprocess(
    coerceNumber,
    z
      .number()
      .optional()
      .default(20)
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  ),
});

export type TextValidateInput = z.infer<typeof TextValidateSchema>;

