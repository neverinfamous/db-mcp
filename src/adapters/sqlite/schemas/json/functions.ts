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

const JsonPropertySchemaSchema = z.object({
  type: z.string(),
  nullable: z.boolean(),
  count: z.number(),
  itemType: z.string().optional(),
});

const JsonDiffEntrySchema = z.object({
  rowid: z.number().optional(),
  path1Value: z.unknown(),
  path2Value: z.unknown(),
  identical: z.boolean(),
});

export const JsonExtractOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonSetOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonRemoveOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonTypeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    types: z.array(z.string().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonArrayLengthOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    lengths: z.array(z.number().nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonKeysOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    keys: z.array(z.union([z.string(), z.number()]).nullable()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonExtractSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().describe("JSON path to extract"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonSetSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().describe("JSON path"),
  value: z.unknown().describe("Value to set"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonRemoveSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().describe("JSON path to remove"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export type JsonExtractInput = z.infer<typeof JsonExtractSchema>;

export type JsonSetInput = z.infer<typeof JsonSetSchema>;

export type JsonRemoveInput = z.infer<typeof JsonRemoveSchema>;

export const JsonTypeSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().optional().describe("JSON path (defaults to $)"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonArrayLengthSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().optional().describe("Path to array (defaults to $)"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonArrayAppendSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().describe("Path to array"),
  value: z.unknown().describe("Value to append"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

export const JsonKeysSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().optional().describe("Path to object (defaults to $)"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
});

