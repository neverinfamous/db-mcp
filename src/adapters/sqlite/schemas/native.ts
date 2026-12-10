import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";

// =============================================================================
// Transaction Tool Output Schemas (8 tools - Native only)
// =============================================================================

export const TransactionBeginOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    mode: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionCommitOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionRollbackOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionSavepointOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    name: z.string().optional(),
    savepoint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionReleaseOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    name: z.string().optional(),
    savepoint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionRollbackToOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    name: z.string().optional(),
    savepoint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionExecuteOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    statementsExecuted: z.number().optional(),
    results: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TransactionStatusOutputSchema = z
  .object({
    success: z.boolean(),
    status: z
      .enum(["active", "none"])
      .optional()
      .describe(
        'Transaction state: "active" (transaction in progress) or "none" (no active transaction)',
      ),
    active: z
      .boolean()
      .optional()
      .describe("Whether a transaction is currently in progress"),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Window Function Tool Output Schemas (6 tools - Native only)
// =============================================================================

const RowNumberResultSchema = z
  .object({
    row_number: z.number(),
  })
  .loose();

export const WindowRowNumberOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(RowNumberResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const RankValueSchema = z.union([z.number(), z.string(), z.null()]).optional();

const RankResultSchema = z
  .object({
    rank: RankValueSchema,
    dense_rank: RankValueSchema,
    percent_rank: RankValueSchema,
    cume_dist: RankValueSchema,
  })
  .loose();

export const WindowRankOutputSchema = z
  .object({
    success: z.boolean(),
    rankType: z.string().optional(),
    rowCount: z.number().optional(),
    rows: z.array(RankResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const LagLeadResultSchema = z
  .object({
    lag_value: z.unknown().optional(),
    lead_value: z.unknown().optional(),
  })
  .loose();

export const WindowLagLeadOutputSchema = z
  .object({
    success: z.boolean(),
    direction: z.string().optional(),
    offset: z.number().optional(),
    rowCount: z.number().optional(),
    rows: z.array(LagLeadResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const RunningTotalResultSchema = z
  .object({
    running_total: z.union([z.number(), z.string(), z.null()]),
  })
  .loose();

export const WindowRunningTotalOutputSchema = z
  .object({
    success: z.boolean(),
    valueColumn: z.string().optional(),
    rowCount: z.number().optional(),
    rows: z.array(RunningTotalResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const MovingAvgResultSchema = z
  .object({
    moving_avg: z.union([z.number(), z.string(), z.null()]),
  })
  .loose();

export const WindowMovingAvgOutputSchema = z
  .object({
    success: z.boolean(),
    valueColumn: z.string().optional(),
    windowSize: z.number().optional(),
    preceding: z.number().optional(),
    following: z.number().optional(),
    rowCount: z.number().optional(),
    rows: z.array(MovingAvgResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const NtileResultSchema = z
  .object({
    ntile: z.number(),
  })
  .loose();

export const WindowNtileOutputSchema = z
  .object({
    success: z.boolean(),
    buckets: z.number().optional(),
    rowCount: z.number().optional(),
    rows: z.array(NtileResultSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
