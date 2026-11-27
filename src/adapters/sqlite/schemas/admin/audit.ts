import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";

const CANONICAL_INT_RE = /^-?(?:0|[1-9]\d*)$/;

const coerceNumber = (val: unknown): unknown => {
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!CANONICAL_INT_RE.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? num : val;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (val === undefined || typeof val === "boolean") return val;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return val;
};
export const AuditListBackupsSchema = z
  .object({
    limit: z
      .union([z.number(), z.string()])
      .nullable()
      .optional()
      .describe("Maximum number of snapshots to return (default 10, max 100)"),
    offset: z
      .union([z.number(), z.string()])
      .nullable()
      .optional()
      .describe("Pagination offset (default 0)"),
  })
  .strict();

export const AuditListBackupsValidationSchema = z
  .object({
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(100).optional())
      .transform((v) => v ?? 10),
    offset: z
      .preprocess(coerceNumber, z.number().int().min(0).optional())
      .transform((v) => v ?? 0),
  })
  .strict();

export const AuditGetBackupSchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe("Snapshot filename from sqlite_audit_list_backups results"),
  })
  .strict();

export const AuditGetBackupValidationSchema = z
  .object({
    filename: z.string().min(1, "filename is required"),
  })
  .strict();

export const ServerConfigSchema = z
  .object({
    action: z
      .string()
      .optional()
      .describe("Whether to get or set the configuration value ('get' or 'set')"),
    setting: z
      .string()
      .optional()
      .describe("The setting to modify (e.g., 'logLevel')"),
    value: z
      .string()
      .optional()
      .describe(
        "The new value for the setting (e.g., 'debug', 'info', 'warning')",
      ),
  })
  .strict();

export const ServerConfigValidationSchema = z
  .object({
    action: z.enum(["get", "set"]),
    setting: z.enum(["logLevel"]).optional(),
    value: z.string().optional(),
  })
  .strict();

export const ServerConfigOutputSchema = z
  .object({
    success: z.boolean(),
    config: z.object({ logLevel: z.string() }).optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AuditRestoreBackupSchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe(
        "Snapshot filename from sqlite_audit_list_backups results (e.g., '2025-01-01T00-00-00-000Z_sqlite_drop_table_users.snapshot.json.gz')",
      ),
    dryRun: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe(
        "If true, returns the DDL that would be executed without applying changes",
      ),
    dry_run: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe("Compatibility alias for dryRun"),
  })
  .strict();

export const AuditRestoreBackupValidationSchema = z
  .object({
    filename: z.string().min(1, "filename is required"),
    dryRun: z.preprocess(coerceBoolean, z.boolean().optional()),
    dry_run: z.preprocess(coerceBoolean, z.boolean().optional()),
  })
  .strict()
  .transform((data) => ({
    filename: data.filename,
    dryRun: data.dryRun ?? data.dry_run ?? false,
  }));

export const AuditDiffBackupSchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe("Snapshot filename to compare against the live database schema"),
  })
  .strict();

export const AuditDiffBackupValidationSchema = z
  .object({
    filename: z.string().min(1, "filename is required"),
  })
  .strict();

export const AuditSearchSchema = z
  .object({
    tool: z.string().optional().describe("Filter by exact tool name"),
    category: z
      .string()
      .optional()
      .describe("Filter by operation category ('read', 'write', 'admin', 'auth', 'error')"),
    success: z
      .union([z.boolean(), z.string()])
      .optional()
      .describe("Filter by success status"),
    requestId: z.string().optional().describe("Filter by exact request ID"),
    fromTimestamp: z
      .string()
      .optional()
      .describe("Filter by start timestamp (ISO 8601)"),
    toTimestamp: z
      .string()
      .optional()
      .describe("Filter by end timestamp (ISO 8601)"),
    limit: z
      .union([z.number(), z.string()])
      .nullable()
      .optional()
      .describe("Maximum number of entries to return (default 10)"),
    offset: z
      .union([z.number(), z.string()])
      .nullable()
      .optional()
      .describe("Pagination offset (default 0)"),
  })
  .strict();

export const AuditSearchValidationSchema = z
  .object({
    tool: z.string().optional(),
    category: z.enum(["read", "write", "admin", "auth", "error"]).optional(),
    success: z.preprocess(coerceBoolean, z.boolean().optional()),
    requestId: z.string().optional(),
    fromTimestamp: z.string().optional(),
    toTimestamp: z.string().optional(),
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(1000).optional())
      .transform((v) => v ?? 10),
    offset: z
      .preprocess(coerceNumber, z.number().int().min(0).optional())
      .transform((v) => v ?? 0),
  })
  .strict();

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

export type AuditGetBackupInput = z.infer<typeof AuditGetBackupSchema>;

export type ServerConfigInput = z.infer<typeof ServerConfigSchema>;

export type AuditListBackupsInput = z.infer<typeof AuditListBackupsSchema>;

export type AuditRestoreBackupInput = z.infer<typeof AuditRestoreBackupSchema>;

export type AuditDiffBackupInput = z.infer<typeof AuditDiffBackupSchema>;

export type AuditSearchInput = z.infer<typeof AuditSearchSchema>;

