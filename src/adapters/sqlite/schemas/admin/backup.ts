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

export const BackupSchema = z.object({
  targetPath: z.string().describe("Path for backup file"),
});

export const RestoreSchema = z.object({
  sourcePath: z.string().describe("Path to backup file to restore from"),
  allowTriggers: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted.",
    ),
});

export const VerifyBackupSchema = z.object({
  backupPath: z.string().describe("Path to backup file to verify"),
});

export const AttachDatabaseSchema = z.object({
  filepath: z.string().describe("Path to the database file to attach"),
  alias: z
    .string()
    .regex(
      /^[a-zA-Z_]\w*$/,
      "Alias must start with a letter or underscore and contain only alphanumeric characters",
    )
    .describe("Schema alias for the attached database (e.g., 'analytics')"),
});

export const DetachDatabaseSchema = z.object({
  alias: z
    .string()
    .describe("Schema alias of the database to detach (cannot be 'main')"),
});

export const SqlDumpSchema = z.object({
  outputPath: z
    .string()
    .describe(
      "Absolute path where the SQL text dump file will be written (e.g. '/path/to/dump.sql')",
    ),
});

export const BackupOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    path: z.string().optional(),
    sizeBytes: z.number().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const SqlDumpOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    path: z.string().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const RestoreOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sourcePath: z.string().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
    skippedTables: z.array(z.string()).optional(),
    note: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const VerifyBackupOutputSchema = z
  .object({
    success: z.boolean(),
    valid: z.boolean().optional(),
    pageCount: z.number().optional(),
    pageSize: z.number().optional(),
    integrity: z.enum(["ok", "errors_found"]).optional(),
    messages: z.array(z.string()).optional(),
    message: z.string().optional(),
    wasmLimitation: z.boolean().optional(),
    backupPath: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AttachDatabaseOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    alias: z.string().optional(),
    filepath: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const DetachDatabaseOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    alias: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type BackupInput = z.infer<typeof BackupSchema>;

export type RestoreInput = z.infer<typeof RestoreSchema>;

export type VerifyBackupInput = z.infer<typeof VerifyBackupSchema>;

export type AttachDatabaseInput = z.infer<typeof AttachDatabaseSchema>;

export type DetachDatabaseInput = z.infer<typeof DetachDatabaseSchema>;

