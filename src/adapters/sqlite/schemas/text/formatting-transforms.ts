import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { coerceNumber, nullToUndefined } from "./formatting-split-concat.js";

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

export const TextTrimSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to trim"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z.preprocess(
    nullToUndefined,
    z
      .string()
      .optional()
      .default("both")
      .describe("Trim mode: 'both', 'left', or 'right'"),
  ),
  characters: z.preprocess(
    nullToUndefined,
    z
      .string()
      .max(1000)
      .optional()
      .describe("Characters to remove (default: whitespace)"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextCaseSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to transform"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextSubstringSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to extract from"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  start: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .describe("Start position (1-indexed)"),
  ),
  length: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .describe("Number of characters"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextNormalizeSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to normalize"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z
    .string()
    .describe(
      "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
    ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
});

export type TextTrimInput = z.infer<typeof TextTrimSchema>;
export type TextCaseInput = z.infer<typeof TextCaseSchema>;
export type TextSubstringInput = z.infer<typeof TextSubstringSchema>;
export type TextNormalizeInput = z.infer<typeof TextNormalizeSchema>;
