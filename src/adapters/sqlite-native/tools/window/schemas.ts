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
  WindowRunningTotalSchema,
  WindowRunningTotalPostPreprocessSchema,
  WindowRunningTotalValidationSchema,
} from "../../../sqlite/schemas/stats/window-running-total.js";
import {
  WindowMovingAvgSchema,
  WindowMovingAvgPostPreprocessSchema,
  WindowMovingAvgValidationSchema,
} from "../../../sqlite/schemas/stats/window-moving-avg.js";
import { resolveNtileAliases } from "./schema-metric-aliases.js";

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
  WindowRunningTotalSchema as RunningTotalSchema,
  WindowRunningTotalPostPreprocessSchema as RunningTotalPostPreprocessSchema,
  WindowRunningTotalValidationSchema as RunningTotalValidationSchema,
  WindowMovingAvgSchema as MovingAverageSchema,
  WindowMovingAvgPostPreprocessSchema as MovingAveragePostPreprocessSchema,
  WindowMovingAvgValidationSchema as MovingAverageValidationSchema,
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
