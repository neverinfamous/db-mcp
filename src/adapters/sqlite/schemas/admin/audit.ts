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

export const AuditListBackupsSchema = z.object({
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .default(10)
      .describe("Maximum number of snapshots to return (default 10, max 100)"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0).describe("Pagination offset"),
  ),
});

export const AuditRestoreBackupSchema = z.object({
  filename: z
    .string()
    .describe(
      "Snapshot filename from sqlite_audit_list_backups results (e.g., '2025-01-01T00-00-00-000Z_sqlite_drop_table_users.snapshot.json.gz')",
    ),
  dryRun: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "If true, returns the DDL that would be executed without applying changes",
    ),
});

export const AuditDiffBackupSchema = z.object({
  filename: z
    .string()
    .describe("Snapshot filename to compare against the live database schema"),
});

export const AuditSearchSchema = z.object({
  tool: z.string().optional().describe("Filter by exact tool name"),
  category: z
    .enum(["read", "write", "admin", "auth", "error"])
    .optional()
    .describe("Filter by operation category"),
  success: z.boolean().optional().describe("Filter by success status"),
  requestId: z.string().optional().describe("Filter by exact request ID"),
  fromTimestamp: z
    .string()
    .optional()
    .describe("Filter by start timestamp (ISO 8601)"),
  toTimestamp: z
    .string()
    .optional()
    .describe("Filter by end timestamp (ISO 8601)"),
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .default(10)
      .describe("Maximum number of entries to return (default 10)"),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0).describe("Pagination offset"),
  ),
});

export const AuditListBackupsOutputSchema = z
  .object({
    success: z.boolean(),
    snapshots: z.array(z.unknown()).optional(),
    count: z.number().optional(),
    totalCount: z.number().optional(),
    _meta: z.object({ tokenEstimate: z.number() }).optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditGetBackupOutputSchema = z
  .object({
    success: z.boolean(),
    metadata: z.unknown().optional(),
    ddl: z.string().optional(),
    data: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditCleanupOutputSchema = z
  .object({
    success: z.boolean(),
    deletedCount: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditDiffBackupOutputSchema = z
  .object({
    success: z.boolean(),
    diffs: z.array(z.unknown()).optional(),
    snapshotTimestamp: z.string().optional(),
    snapshotTarget: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditRestoreBackupOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    ddl: z.string().optional(),
    dryRun: z.boolean().optional(),
    changesApplied: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditSearchOutputSchema = z
  .object({
    success: z.boolean(),
    entries: z.array(z.unknown()).optional(),
    count: z.number().optional(),
    totalCount: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type AuditListBackupsInput = z.infer<typeof AuditListBackupsSchema>;

export type AuditRestoreBackupInput = z.infer<typeof AuditRestoreBackupSchema>;

export type AuditDiffBackupInput = z.infer<typeof AuditDiffBackupSchema>;

export type AuditSearchInput = z.infer<typeof AuditSearchSchema>;

