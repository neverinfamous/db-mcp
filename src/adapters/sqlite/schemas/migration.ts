import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";

const coerceEnumValues =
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

const coerceNumber = (val: unknown): unknown => {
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
    if (trimmed === "") return undefined;
    if (/^[-+]?(?:0[xXbBoO]|Infinity)/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (num === 0 ? 0 : num) : val;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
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

// =============================================================================
// Input Schemas
// =============================================================================

export const MigrationInitSchema = z.object({}).strict().default({});

export const MigrationRecordSchema = z.object({
  version: z
    .string()
    .max(100, "Version must be 100 characters or less")
    .describe("Version identifier (e.g., '1.0.0', '2024-01-15-add-users'). MUST contain only alphanumeric characters, dots, dashes, or underscores."),
  description: z
    .string()
    .max(1024, "Description must be 1024 characters or less")
    .nullable()
    .optional()
    .describe("Human-readable description of the migration"),
  migrationSql: z
    .string()
    .optional()
    .describe("The DDL/SQL statements applied. Note: Either sql or migrationSql MUST be provided."),
  sql: z
    .string()
    .optional()
    .describe("The DDL/SQL statements applied (alias for migrationSql). Note: Either sql or migrationSql MUST be provided."),
  rollbackSql: z.string().nullable().optional().describe("SQL to reverse this migration"),
  sourceSystem: z
    .string()
    .max(50, "Source system must be 50 characters or less")
    .nullable()
    .optional()
    .describe("Origin system (e.g., 'manual', 'agent', 'prisma')"),
  appliedBy: z
    .string()
    .max(100, "Applied by must be 100 characters or less")
    .nullable()
    .optional()
    .describe("Who/what applied this migration (e.g., agent name, user)"),
  appliedAt: z
    .string()
    .nullable()
    .optional()
    .describe("ISO 8601 timestamp of when it was applied (defaults to now). MUST be a valid timestamp string."),
}).strict();

function isValidTimestampString(val: string): boolean {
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

function normalizeMigrationRecordInput(val: unknown): unknown {
  if (val === null || typeof val !== "object" || Array.isArray(val)) return val;
  const aliasMap: Record<string, string> = {
    migration_sql: "migrationSql",
    rollback_sql: "rollbackSql",
    downSql: "rollbackSql",
    down_sql: "rollbackSql",
    undoSql: "rollbackSql",
    undo_sql: "rollbackSql",
    source_system: "sourceSystem",
    source: "sourceSystem",
    origin: "sourceSystem",
    system: "sourceSystem",
    applied_by: "appliedBy",
    author: "appliedBy",
    applied_at: "appliedAt",
    upSql: "sql",
    up_sql: "sql",
    query: "sql",
    ddl: "sql",
    statement: "sql",
  };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!(k in aliasMap)) {
      if ((k === "sql" || k === "migrationSql") && v === null) {
        continue;
      }
      out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = aliasMap[k];
    if (canonical !== undefined) {
      if ((canonical === "sql" || canonical === "migrationSql") && v === null) {
        continue;
      }
      if (
        out[canonical] === undefined ||
        (out[canonical] === null && v !== null && v !== undefined)
      ) {
        out[canonical] = v;
      }
    }
  }
  if (
    out["appliedAt"] instanceof Date ||
    Object.prototype.toString.call(out["appliedAt"]) === "[object Date]"
  ) {
    const d = out["appliedAt"] as Date;
    out["appliedAt"] = Number.isNaN(d.getTime())
      ? "Invalid Date"
      : d.toISOString();
  }
  return out;
}

function normalizeMigrationRollbackInput(val: unknown): unknown {
  if (val === null || typeof val !== "object" || Array.isArray(val)) return val;
  const aliasMap: Record<string, string> = {
    migrationId: "id",
    migration_id: "id",
    dry_run: "dryRun",
  };
  const optionalKnownKeys = new Set(["id", "version", "dryRun"]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!(k in aliasMap)) {
      if (optionalKnownKeys.has(k) && v === null) {
        continue;
      }
      out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = aliasMap[k];
    if (canonical !== undefined && out[canonical] === undefined) {
      if (v === null) {
        continue;
      }
      out[canonical] = v;
    }
  }
  return out;
}

export const MigrationRecordValidationSchema = z.preprocess(
  normalizeMigrationRecordInput,
  MigrationRecordSchema.superRefine((data, ctx) => {
    if (!/^[a-zA-Z0-9_.-]+$/.test(data.version)) {
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message:
          "Version must contain only alphanumeric characters, dots, dashes, or underscores",
      });
    }
    if (!data.migrationSql && !data.sql) {
      ctx.addIssue({
        code: "custom",
        path: ["sql"],
        message: "Either sql or migrationSql must be provided",
      });
    } else if (
      data.migrationSql !== undefined &&
      data.sql !== undefined &&
      data.migrationSql.trim() !== "" &&
      data.sql.trim() !== "" &&
      data.migrationSql.trim() !== data.sql.trim()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["sql"],
        message:
          "Conflicting sql and migrationSql provided; provide only one or ensure they match",
      });
    }
    if (data.appliedAt !== undefined && data.appliedAt !== null) {
      if (!isValidTimestampString(data.appliedAt)) {
        ctx.addIssue({
          code: "custom",
          path: ["appliedAt"],
          message: "appliedAt must be a valid timestamp string",
        });
      }
    }
  }),
);

export const MigrationApplySchema = MigrationRecordSchema;

export const MigrationApplyValidationSchema = MigrationRecordValidationSchema;

export const MigrationRollbackSchema = z.object({
  id: z.preprocess(
    coerceNumber,
    z
      .union([z.number(), z.string()])
      .refine((v) => v === undefined || typeof v === "number", {
        message: "Expected number, received string",
      })
      .optional()
      .describe("Migration ID to roll back. Note: Either id or version MUST be provided."),
  ),
  version: z
    .string()
    .optional()
    .describe("Migration version to roll back (alternative to id). MUST contain only alphanumeric characters, dots, dashes, or underscores. Note: Either id or version MUST be provided."),
  dryRun: z.preprocess(
    coerceBoolean,
    z.boolean()
      .optional()
      .describe(
        "If true, return the rollback SQL without executing (default: false)",
      )
  ),
}).strict();

export const MigrationRollbackValidationSchema = z.preprocess(
  normalizeMigrationRollbackInput,
  MigrationRollbackSchema.superRefine((data, ctx) => {
    if (data.id === undefined && data.version === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message: "Either id or version must be provided",
      });
    }
    if (
      typeof data.id === "number" &&
      (!Number.isSafeInteger(data.id) || data.id < 1)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["id"],
        message: "Migration ID must be a positive integer",
      });
    }
    if (data.version !== undefined && !/^[a-zA-Z0-9_.-]+$/.test(data.version)) {
      ctx.addIssue({
        code: "custom",
        path: ["version"],
        message:
          "Version must contain only alphanumeric characters, dots, dashes, or underscores",
      });
    }
  }),
);

function normalizeMigrationHistoryInput(val: unknown): unknown {
  if (val === null || val === undefined) return {};
  if (typeof val !== "object" || Array.isArray(val)) return val;
  const aliasMap: Record<string, string> = {
    source_system: "sourceSystem",
    source: "sourceSystem",
    origin: "sourceSystem",
    system: "sourceSystem",
    maxResults: "limit",
    max_results: "limit",
    maxRows: "limit",
    max_rows: "limit",
    topK: "limit",
    top_k: "limit",
    pageSize: "limit",
    page_size: "limit",
    pageOffset: "offset",
    page_offset: "offset",
    skip: "offset",
  };
  const optionalKnownKeys = new Set([
    "status",
    "sourceSystem",
    "limit",
    "offset",
    "compact",
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!(k in aliasMap)) {
      if (optionalKnownKeys.has(k) && v === null) {
        continue;
      }
      out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = aliasMap[k];
    if (canonical !== undefined && out[canonical] === undefined) {
      if (v === null) {
        continue;
      }
      out[canonical] = v;
    }
  }
  return out;
}

export const MigrationHistorySchema = z
  .object({
    status: z.preprocess(
      coerceEnumValues(["applied", "recorded", "rolled_back", "failed"]),
      z.enum(["applied", "recorded", "rolled_back", "failed"]).optional()
    ).describe("Filter by status"),
    sourceSystem: z.string().max(50, "Source system filter must be 50 characters or less").optional().describe("Filter by source system"),
    limit: z.preprocess(
      coerceNumber,
      z.number().int().min(1).max(1000).optional()
    ).describe("Maximum records to return (default: 50)"),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional()
    ).describe("Offset for pagination (default: 0)"),
    compact: z.preprocess(
      coerceBoolean,
      z.boolean()
        .optional()
        .describe(
          "Omit migrationHash and sourceSystem from records to reduce payload (default: false)",
        )
    ),
  })
  .strict()
  .default({});

export const MigrationHistoryValidationSchema = z.preprocess(
  normalizeMigrationHistoryInput,
  MigrationHistorySchema,
);

export const MigrationStatusSchema = z.object({}).strict().default({});

// =============================================================================
// Types
// =============================================================================

export type MigrationInitInput = z.infer<typeof MigrationInitSchema>;
export type MigrationRecordInput = z.infer<typeof MigrationRecordSchema>;
export type MigrationRecordValidationInput = z.infer<
  typeof MigrationRecordValidationSchema
>;
export type MigrationApplyInput = z.infer<typeof MigrationApplySchema>;
export type MigrationApplyValidationInput = z.infer<
  typeof MigrationApplyValidationSchema
>;
export type MigrationRollbackInput = z.infer<typeof MigrationRollbackSchema>;
export type MigrationRollbackValidationInput = z.infer<
  typeof MigrationRollbackValidationSchema
>;
export type MigrationHistoryInput = z.infer<typeof MigrationHistorySchema>;
export type MigrationHistoryValidationInput = z.infer<
  typeof MigrationHistoryValidationSchema
>;
export type MigrationStatusInput = z.infer<typeof MigrationStatusSchema>;
