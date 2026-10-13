import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../../../sqlite/schemas/where.js";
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
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of rows to skip"),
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
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of rows to skip"),
  ),
});

export const LagLeadSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  direction: z.preprocess(
    (val) => typeof val === "string" ? val.toLowerCase() : val,
    z.enum(["lag", "lead"]).optional().default("lag").describe("LAG (previous) or LEAD (next) row")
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
  defaultValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().describe("Default value if no row exists"),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
  pageOffset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of rows to skip for pagination"),
  ),
});

export const RunningTotalSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to sum"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  partitionBy: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Reset running total for each partition"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of rows to skip"),
  ),
});

export const MovingAverageSchema = z.object({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Column to average"),
  orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
  windowSize: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .optional()
      .default(7)
      .describe("Number of rows in the moving window (default: 7)"),
  ),
  preceding: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of preceding rows in the moving window"),
  ),
  following: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of following rows in the moving window"),
  ),
  partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
  selectColumns: z
    .array(z.string())
    .optional()
    .describe("Columns to include in result"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE clause conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Number of rows to skip"),
  ),
});

const resolveNtileAliases = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj["numBuckets"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["numBuckets"];
  if (obj["tiles"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["tiles"];
  if (obj["n"] !== undefined && obj["buckets"] === undefined) obj["buckets"] = obj["n"];
  if (obj["partition"] !== undefined && obj["partitionBy"] === undefined) obj["partitionBy"] = obj["partition"];
  if (obj["order"] !== undefined && obj["orderBy"] === undefined) obj["orderBy"] = obj["order"];
  return obj;
};

export const NtileSchema = z.preprocess(
  resolveNtileAliases,
  z.object({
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
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE clause conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional().default(20).describe("Maximum rows to return"),
    ),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Number of rows to skip"),
    ),
  }),
);
