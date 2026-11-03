import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../../../sqlite/schemas/where.js";
import { coerceNumber } from "./helpers.js";
import {
  coerceRankType,
  resolveRankAliases,
  resolveRowNumberAliases,
} from "./schema-common-aliases.js";
import {
  resolveLagLeadAliases,
  resolveMovingAverageAliases,
  resolveNtileAliases,
  resolveRunningTotalAliases,
} from "./schema-metric-aliases.js";

// Schemas
export const RowNumberSchema = z.preprocess(
  resolveRowNumberAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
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

export const RankSchema = z.preprocess(
  resolveRankAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by (determines rank)"),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .describe("Columns to include in result"),
    rankType: z.preprocess(
      coerceRankType,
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
  }),
);

export const LagLeadSchema = z.preprocess(
  resolveLagLeadAliases,
  z.object({
    table: z.string().trim().min(1).describe("Table name"),
    column: z.string().trim().min(1).describe("Column to get lag/lead value from"),
    orderBy: z.string().trim().min(1).describe("Column(s) to order by"),
    direction: z.preprocess(
      (val) =>
        typeof val === "string"
          ? val
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : val,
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
    defaultValue: z.preprocess(
      (val) => {
        if (typeof val === "bigint") {
          if (
            val >= BigInt(Number.MIN_SAFE_INTEGER) &&
            val <= BigInt(Number.MAX_SAFE_INTEGER)
          ) {
            return Number(val);
          }
          if (
            val >= -9223372036854775808n &&
            val <= 9223372036854775807n
          ) {
            return val.toString();
          }
          return val;
        }
        if (typeof val === "number" && Object.is(val, -0)) {
          return 0;
        }
        return val;
      },
      z
        .union([z.string(), z.number(), z.boolean(), z.null()])
        .optional()
        .describe("Default value if no row exists"),
    ),
    partitionBy: z.string().trim().min(1).optional().describe("Column(s) to partition by"),
    selectColumns: z
      .array(z.string().trim().min(1))
      .min(1)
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
  }),
);

export const RunningTotalSchema = z.preprocess(
  resolveRunningTotalAliases,
  z.object({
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
      .array(z.string().trim().min(1))
      .min(1)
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

export const MovingAverageSchema = z.preprocess(
  resolveMovingAverageAliases,
  z.object({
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
      .array(z.string().trim().min(1))
      .min(1)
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
      .array(z.string().trim().min(1))
      .min(1)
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
