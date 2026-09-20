import { z } from "zod";
import { WhereConditionSchema } from "../../../sqlite/schemas/where.js";
import { coerceNumber, coerceEnumValues } from "./helpers.js";

// Schemas
export const RowNumberSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});

export const RankSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  rankType: z.preprocess(
    coerceEnumValues(["rank", "dense_rank", "percent_rank", "cume_dist"]),
    z
      .enum(["rank", "dense_rank", "percent_rank", "cume_dist"])
      .optional()
      .default("rank")
      .describe("Rank function type"),
  ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});

export const LagLeadSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  direction: z.preprocess(
    (val) => typeof val === "string" ? val.toLowerCase() : val,
    z.enum(["lag", "lead"]).describe("LAG (previous) or LEAD (next) row")
  ),
  offset: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(0)
      .optional()
      .default(1)
      .describe("Number of rows to look back/ahead"),
  ),
  defaultValue: z.preprocess(
    (val) => {
      if (val === null) return "NULL";
      if (typeof val === "string") return val;
      if (typeof val === "number" || typeof val === "boolean") return String(val);
      if (val !== undefined) return JSON.stringify(val);
      return val;
    },
    z.string().optional()
  ).describe("Default value if no row exists"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});

export const RunningTotalSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to sum"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  partitionBy: z
    .string().min(1)
    .optional()
    .describe("Reset running total for each partition"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});

export const MovingAverageSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to average"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  windowSize: z.preprocess(
    coerceNumber,
    z.number().int().min(1).describe("Number of rows in the moving window"),
  ),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});

export const NtileSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  buckets: z.preprocess(
    coerceNumber,
    z.number().int().min(1).describe("Number of buckets (e.g., 4 for quartiles)"),
  ),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
});
