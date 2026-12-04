import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_MIGRATION_CODE_MODE_INPUT,
  INVALID_MIGRATION_INIT_DIRECT_INPUT,
  INVALID_MIGRATION_STATUS_DIRECT_INPUT,
  preprocessMigrationInitCodeModeInput,
  preprocessMigrationInitDirectInput,
  preprocessMigrationStatusCodeModeInput,
  preprocessMigrationStatusDirectInput,
} from "./direct-preprocess.js";

export const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown => {
    if (val === null) return undefined;
    if (typeof val !== "string") return val;
    const unquoted = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (allowed.includes(unquoted)) return unquoted;
    const underscored = unquoted.replace(/[\s-]+/g, "_");
    if (allowed.includes(underscored)) return underscored;
    if (
      (unquoted === "rolledback" || underscored === "rolled_back") &&
      allowed.includes("rolled_back")
    ) {
      return "rolled_back";
    }
    return val;
  };

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (/^[-+]?(?:0[xXbBoO]|Infinity)/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (num === 0 ? 0 : num) : val;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
  }
  return val;
};

/**
 * Migration record entry (shared sub-schema)
 */
export const MigrationRecordEntry = z.object({
  id: z.number(),
  version: z.string(),
  description: z.string().nullable(),
  appliedAt: z.string(),
  appliedBy: z.string().nullable(),
  migrationHash: z.string().optional(),
  sourceSystem: z.string().nullable().optional(),
  status: z.string(),
  rolledBackAt: z.string().nullable().optional(),
});

/**
 * sqlite_migration_init output
 */
export const MigrationInitOutputSchema = z
  .object({
    success: z.boolean(),
    tableCreated: z.boolean().optional(),
    tableName: z.string().optional(),
    existingRecords: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_migration_record output
 */
export const MigrationRecordOutputSchema = z
  .object({
    success: z.boolean(),
    record: MigrationRecordEntry.optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_migration_apply output
 */
export const MigrationApplyOutputSchema = z
  .object({
    success: z.boolean(),
    record: MigrationRecordEntry.optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_migration_rollback output
 */
export const MigrationRollbackOutputSchema = z
  .object({
    success: z.boolean(),
    dryRun: z.boolean().optional(),
    rollbackSql: z.string().nullable().optional(),
    warning: z.string().optional(),
    record: MigrationRecordEntry.optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_migration_history output
 */
export const MigrationHistoryOutputSchema = z
  .object({
    success: z.boolean(),
    records: z.array(MigrationRecordEntry).optional(),
    total: z.number().optional(),
    limit: z.number().optional(),
    offset: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_migration_status output
 */
export const MigrationStatusOutputSchema = z
  .object({
    success: z.boolean(),
    initialized: z.boolean().optional(),
    latestVersion: z.string().nullable().optional(),
    latestAppliedAt: z.string().nullable().optional(),
    counts: z
      .object({
        total: z.number(),
        applied: z.number(),
        recorded: z.number(),
        rolledBack: z.number(),
        failed: z.number(),
      })
      .optional(),
    sourceSystems: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({})
// so McpServer.normalizeObjectSchema() preserves additionalProperties: false in tools/list.
export const MigrationInitSchema = z.object({}).strict();
export type MigrationInitInput = z.infer<typeof MigrationInitSchema>;

/** Direct MCP handler-side validation schema for `sqlite_migration_init`. */
export const MigrationInitValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationInitDirectInput,
  INVALID_MIGRATION_INIT_DIRECT_INPUT,
  MigrationInitSchema,
);

/** Code Mode handler-side validation schema for `sqlite_migration_init`. */
export const MigrationInitCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessMigrationInitCodeModeInput,
    INVALID_MIGRATION_CODE_MODE_INPUT,
    MigrationInitSchema,
  );

export const MigrationStatusSchema = z.object({}).strict();
export type MigrationStatusInput = z.infer<typeof MigrationStatusSchema>;

/** Direct MCP handler-side validation schema for `sqlite_migration_status`. */
export const MigrationStatusValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationStatusDirectInput,
  INVALID_MIGRATION_STATUS_DIRECT_INPUT,
  MigrationStatusSchema,
);

/** Code Mode handler-side validation schema for `sqlite_migration_status`. */
export const MigrationStatusCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessMigrationStatusCodeModeInput,
    INVALID_MIGRATION_CODE_MODE_INPUT,
    MigrationStatusSchema,
  );

export function isValidTimestampString(val: string): boolean {
  const trimmed = val.trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):?(\d{2}))?)?$/.exec(
      trimmed,
    );
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() + 1 !== month ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }
  if (match[4] !== undefined && match[5] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return false;
  }
  if (match[8] !== undefined && match[9] !== undefined) {
    const tzHour = Number(match[8]);
    const tzMinute = Number(match[9]);
    if (tzHour > 23 || tzMinute > 59) return false;
  }
  const d = new Date(trimmed);
  return !isNaN(d.getTime());
}
