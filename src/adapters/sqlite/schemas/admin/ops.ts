/* eslint-disable */
// @ts-nocheck
import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const IndexColumnSchema = z.object({
  name: z.string(),
  seqno: z.number(),
});

const IndexStatsEntrySchema = z.object({
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean(),
  columns: z.array(IndexColumnSchema),
});

const DatabaseListEntrySchema = z.object({
  seq: z.number(),
  name: z.string(),
  file: z.string(),
});

const PragmaTableInfoColumnSchema = z.object({
  cid: z.number(),
  name: z.string(),
  type: z.string(),
  notNull: z.boolean(),
  defaultValue: z.unknown().nullable(),
  pk: z.number(),
});

export const AnalyzeSchema = z.object({
  table: z
    .string()
    .optional()
    .describe("Specific table to analyze (default: all)"),
});

export const OptimizeSchema = z.object({
  table: z.string().optional().describe("Specific table to optimize"),
  reindex: z.boolean().optional().default(false),
  analyze: z.boolean().optional().default(true),
});

export const VacuumSchema = z.object({
  analyze: z
    .boolean()
    .optional()
    .default(true)
    .describe("Run ANALYZE after VACUUM"),
});

export const VacuumIntoCopySchema = z.object({
  outputPath: z
    .string()
    .describe(
      "Path for the output database file. Creates a compacted copy of the database.",
    ),
});

export const VacuumOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
    sizeChange: z
      .object({
        before: z.number(),
        after: z.number(),
        saved: z.number(),
      })
      .optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AnalyzeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tablesAnalyzed: z.number().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const OptimizeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    operations: z.array(z.string()).optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const VacuumIntoCopyOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    outputPath: z.string().optional(),
    sizeBytes: z.number().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const ReindexSchema = z.object({
  target: z
    .string()
    .optional()
    .describe(
      "Index name, table name, or collation name to reindex. Omit to reindex the entire database.",
    ),
});

export const ReindexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const WalSchema = z.object({
  action: z
    .enum(["status", "enable", "disable", "checkpoint"])
    .describe(
      "WAL action: 'status' = check journal_mode, 'enable' = switch to WAL, 'disable' = switch to DELETE (default journal mode), 'checkpoint' = force WAL checkpoint",
    ),
  checkpointMode: z
    .enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"])
    .optional()
    .default("PASSIVE")
    .describe(
      "Checkpoint mode (only used with 'checkpoint' action). PASSIVE = checkpoint without blocking readers (default). FULL = wait for readers to finish. RESTART = same as FULL but restart WAL file. TRUNCATE = same as RESTART but truncate WAL file to zero bytes.",
    ),
});

export const WalOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    journalMode: z.string().optional(),
    previousMode: z.string().optional(),
    walPages: z.number().optional(),
    checkpointedPages: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type AnalyzeInput = z.infer<typeof AnalyzeSchema>;

export type OptimizeInput = z.infer<typeof OptimizeSchema>;

export type VacuumInput = z.infer<typeof VacuumSchema>;

export type VacuumIntoCopyInput = z.infer<typeof VacuumIntoCopySchema>;

export type ReindexInput = z.infer<typeof ReindexSchema>;

export type WalInput = z.infer<typeof WalSchema>;

