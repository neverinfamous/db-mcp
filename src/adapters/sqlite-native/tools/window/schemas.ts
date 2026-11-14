import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../../../sqlite/schemas/where.js";
import { coerceNumber } from "./helpers.js";
import {
  WindowRowNumberSchema,
  WindowRowNumberPostPreprocessSchema,
  WindowRowNumberValidationSchema,
} from "../../../sqlite/schemas/stats/window-row-number.js";
import {
  WindowRankSchema,
  WindowRankPostPreprocessSchema,
  WindowRankValidationSchema,
} from "../../../sqlite/schemas/stats/window-rank.js";
import {
  WindowLagLeadSchema,
  WindowLagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema,
} from "../../../sqlite/schemas/stats/window-lag-lead.js";
import {
  resolveMovingAverageAliases,
  resolveNtileAliases,
  resolveRunningTotalAliases,
} from "./schema-metric-aliases.js";

// Schemas
export {
  WindowRowNumberSchema as RowNumberSchema,
  WindowRowNumberPostPreprocessSchema as RowNumberPostPreprocessSchema,
  WindowRowNumberValidationSchema as RowNumberValidationSchema,
  WindowRankSchema as RankSchema,
  WindowRankPostPreprocessSchema as RankPostPreprocessSchema,
  WindowRankValidationSchema as RankValidationSchema,
  WindowLagLeadSchema as LagLeadSchema,
  WindowLagLeadPostPreprocessSchema as LagLeadPostPreprocessSchema,
  WindowLagLeadValidationSchema as LagLeadValidationSchema,
};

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
