import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    return val.toLowerCase() === "true" || val === "1";
  }
  return val;
};

const JsonDiffEntrySchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  path1Value: z.unknown().optional(),
  path2Value: z.unknown().optional(),
  identical: z.boolean(),
});

export const JsonMergeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonPrettyOutputSchema = z
  .object({
    success: z.boolean(),
    formatted: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonbConvertOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonNormalizeColumnOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    normalized: z.number().optional(),
    unchanged: z.number().optional(),
    errors: z.number().optional(),
    total: z.number().optional(),
    outputFormat: z.string().optional(),
    firstErrorDetail: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonMergeSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  mergeData: z.record(z.string(), z.unknown()).describe("JSON object to merge"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  deep: z.preprocess(coerceBoolean, z.boolean().optional().default(false).describe("Deep merge")),
  expectedVersion: z.preprocess(
    (val: unknown): unknown => {
      if (typeof val === "string") {
        if (val.trim() === "") return undefined;
        const num = Number(val);
        return isNaN(num) ? val : num;
      }
      return val;
    },
    z.number().optional().describe("Expected version for optimistic concurrency control"),
  ),
});

export const JsonDiffSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path1: z.string().describe("First JSON path to compare (e.g., $.before)"),
  path2: z.string().describe("Second JSON path to compare (e.g., $.after)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1, "limit must be at least 1")
      .optional()
      .default(50)
      .describe("Maximum rows to compare (default: 50, max: 100)"),
  ),
  onlyDifferences: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe("Only return rows where the values differ")
  ),
});

export const JsonDiffOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    diffs: z.array(JsonDiffEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type JsonMergeInput = z.infer<typeof JsonMergeSchema>;

export type JsonDiffInput = z.infer<typeof JsonDiffSchema>;

export const JsonPrettySchema = z.object({
  json: z.string().describe("JSON string to pretty print"),
});

export const JsonbConvertSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column to convert"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonNormalizeColumnSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column to normalize"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  outputFormat: z
    .enum(["preserve", "text", "jsonb"])
    .optional()
    .default("preserve")
    .describe(
      "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
    ),
});

