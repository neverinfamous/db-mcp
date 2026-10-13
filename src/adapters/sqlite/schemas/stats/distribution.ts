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
export const StatsFrequencyOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    distinctValues: z.number().optional(),
    distribution: z
      .array(
        z.object({
          value: z.unknown(),
          frequency: z.number(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsPercentileOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    count: z.number().optional(),
    percentiles: z
      .array(
        z.object({
          percentile: z.number(),
          value: z.number().nullable(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsHistogramOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    range: z
      .object({
        min: z.number(),
        max: z.number(),
      })
      .optional(),
    bucketSize: z.number().optional(),
    buckets: z
      .array(
        z.object({
          bucket: z.number().optional(),
          min: z.number(),
          max: z.number(),
          count: z.number(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const HistogramSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  tableName: z.string().trim().min(1).optional().describe("Alias for table name"),
  column: z.string().trim().min(1).describe("Numeric column"),
  columnName: z.string().trim().min(1).optional().describe("Alias for column name"),
  buckets: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(100).optional().default(10).describe("Number of buckets"),
  ),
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

export const PercentileSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  tableName: z.string().trim().min(1).optional().describe("Alias for table name"),
  column: z.string().trim().min(1).describe("Numeric column"),
  columnName: z.string().trim().min(1).optional().describe("Alias for column name"),
  percentiles: z.array(z.preprocess(coerceNumber, z.number().min(0).max(100))).max(100).describe("Percentiles to compute"),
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

export const FrequencySchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  tableName: z.string().trim().min(1).optional().describe("Alias for table name"),
  column: z.string().trim().min(1).describe("Column to count frequency"),
  columnName: z.string().trim().min(1).optional().describe("Alias for column name"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(20).describe("Maximum number of frequency buckets to return")),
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

export type HistogramInput = z.infer<typeof HistogramSchema>;

export type PercentileInput = z.infer<typeof PercentileSchema>;

export type FrequencyInput = z.infer<typeof FrequencySchema>;

