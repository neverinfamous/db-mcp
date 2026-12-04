import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  coerceBoolean,
  coerceNumber,
  isValidTimestampString,
} from "./outputs-and-helpers.js";
import {
  FORBIDDEN_MIGRATION_OWN_KEYS,
  INVALID_MIGRATION_CODE_MODE_INPUT,
  INVALID_MIGRATION_RECORD_DIRECT_INPUT,
  INVALID_MIGRATION_ROLLBACK_DIRECT_INPUT,
  defineCleanMigrationProperty,
  directMigrationNullToUndefined,
  hasForbiddenMigrationOwnKeys,
  preprocessMigrationRecordDirectInput,
  preprocessMigrationRollbackDirectInput,
  unwrapMigrationCodeModeContainer,
} from "./direct-preprocess.js";

// =============================================================================
// Input Schemas
// =============================================================================

export const MigrationRecordSchema = z.object({
  version: z
    .string()
    .max(100, "Version must be 100 characters or less")
    .optional()
    .describe("Version identifier (e.g., '1.0.0', '2024-01-15-add-users'). MUST contain only alphanumeric characters, dots, dashes, or underscores."),
  description: z
    .string()
    .max(1024, "Description must be 1024 characters or less")
    .nullable()
    .optional()
    .describe("Human-readable description of the migration"),
  migrationSql: z
    .string()
    .max(1_000_000, "Migration SQL exceeds maximum allowed length of 1,000,000 characters")
    .optional()
    .describe("The DDL/SQL statements applied. Note: Either sql or migrationSql MUST be provided."),
  sql: z
    .string()
    .max(1_000_000, "Migration SQL exceeds maximum allowed length of 1,000,000 characters")
    .optional()
    .describe("The DDL/SQL statements applied (alias for migrationSql). Note: Either sql or migrationSql MUST be provided."),
  rollbackSql: z
    .string()
    .max(1_000_000, "Rollback SQL exceeds maximum allowed length of 1,000,000 characters")
    .nullable()
    .optional()
    .describe("SQL to reverse this migration"),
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

export function normalizeMigrationRecordInput(val: unknown): unknown {
  if (val === null || typeof val !== "object" || Array.isArray(val)) return val;
  if (hasForbiddenMigrationOwnKeys(val)) {
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  const aliasMap = new Map<string, string>([
    ["migration_sql", "migrationSql"],
    ["rollback_sql", "rollbackSql"],
    ["downSql", "rollbackSql"],
    ["down_sql", "rollbackSql"],
    ["undoSql", "rollbackSql"],
    ["undo_sql", "rollbackSql"],
    ["source_system", "sourceSystem"],
    ["source", "sourceSystem"],
    ["origin", "sourceSystem"],
    ["system", "sourceSystem"],
    ["applied_by", "appliedBy"],
    ["author", "appliedBy"],
    ["applied_at", "appliedAt"],
    ["upSql", "sql"],
    ["up_sql", "sql"],
    ["query", "sql"],
    ["ddl", "sql"],
    ["statement", "sql"],
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_MIGRATION_OWN_KEYS.has(k)) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    if (!aliasMap.has(k)) {
      if ((k === "sql" || k === "migrationSql") && v === null) {
        continue;
      }
      defineCleanMigrationProperty(out, k, v);
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = aliasMap.get(k);
    if (canonical !== undefined) {
      if ((canonical === "sql" || canonical === "migrationSql") && v === null) {
        continue;
      }
      if (
        out[canonical] === undefined ||
        (out[canonical] === null && v !== null && v !== undefined)
      ) {
        defineCleanMigrationProperty(out, canonical, v);
      }
    }
  }
  const rawAppliedAt = out["appliedAt"];
  if (
    typeof rawAppliedAt === "object" &&
    rawAppliedAt !== null &&
    !hasForbiddenMigrationOwnKeys(rawAppliedAt) &&
    !hasExtraContainerProperties(rawAppliedAt, false) &&
    (rawAppliedAt instanceof Date ||
      Object.prototype.toString.call(rawAppliedAt) === "[object Date]")
  ) {
    try {
      const ms = Date.prototype.getTime.call(rawAppliedAt);
      const d = new Date(ms);
      defineCleanMigrationProperty(
        out,
        "appliedAt",
        Number.isNaN(d.getTime()) ? "Invalid Date" : d.toISOString(),
      );
    } catch {
      // Leave prototype-spoofed Date objects untouched so Zod rejects them cleanly
    }
  }
  return out;
}

export function normalizeMigrationRollbackInput(val: unknown): unknown {
  if (val === null || typeof val !== "object" || Array.isArray(val)) return val;
  if (hasForbiddenMigrationOwnKeys(val)) {
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  const aliasMap = new Map<string, string>([
    ["migrationId", "id"],
    ["migration_id", "id"],
    ["dry_run", "dryRun"],
  ]);
  const optionalKnownKeys = new Set(["id", "version", "dryRun"]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_MIGRATION_OWN_KEYS.has(k)) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    if (!aliasMap.has(k)) {
      if (optionalKnownKeys.has(k) && v === null) {
        continue;
      }
      defineCleanMigrationProperty(out, k, v);
    }
  }
  for (const [k, v] of Object.entries(val)) {
    const canonical = aliasMap.get(k);
    if (canonical !== undefined && out[canonical] === undefined) {
      if (v === null) {
        continue;
      }
      defineCleanMigrationProperty(out, canonical, v);
    }
  }
  return out;
}

const MigrationRecordRefinedSchema = MigrationRecordSchema.extend({
  version: z
    .string()
    .min(1, "Version is required")
    .max(100, "Version must be 100 characters or less"),
})
  .strict()
  .superRefine((data, ctx) => {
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
  },
);

/** Direct MCP handler-side validation schema for `sqlite_migration_record`. */
export const MigrationRecordValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationRecordDirectInput,
  INVALID_MIGRATION_RECORD_DIRECT_INPUT,
  MigrationRecordRefinedSchema,
);

/** Code Mode handler-side validation schema for `sqlite_migration_record`. */
export const MigrationRecordCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val: unknown) =>
      normalizeMigrationRecordInput(unwrapMigrationCodeModeContainer(val)),
    INVALID_MIGRATION_CODE_MODE_INPUT,
    MigrationRecordRefinedSchema,
  );

export const MigrationApplySchema = MigrationRecordSchema;

/** Direct MCP handler-side validation schema for `sqlite_migration_apply`. */
export const MigrationApplyValidationSchema = MigrationRecordValidationSchema;

/** Code Mode handler-side validation schema for `sqlite_migration_apply`. */
export const MigrationApplyCodeModeValidationSchema =
  MigrationRecordCodeModeValidationSchema;

const refineMigrationRollback = (
  data: {
    id?: number | string | undefined;
    version?: string | undefined;
    dryRun?: boolean | undefined;
  },
  ctx: z.RefinementCtx,
): void => {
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
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObject
// without Code Mode coercers so tools/list emits integer/string/boolean types accurately
// and Direct MCP validates literal inputs deterministically.
export const MigrationRollbackSchema = z
  .object({
    id: z
      .preprocess(
        directMigrationNullToUndefined,
        z
          .number()
          .int("Migration ID must be a positive integer")
          .min(1, "Migration ID must be a positive integer")
          .optional(),
      )
      .describe(
        "Migration ID to roll back. Note: Either id or version MUST be provided.",
      ),
    version: z
      .preprocess(
        directMigrationNullToUndefined,
        z
          .string()
          .max(100, "Version must be 100 characters or less")
          .optional(),
      )
      .describe(
        "Migration version to roll back (alternative to id). MUST contain only alphanumeric characters, dots, dashes, or underscores. Note: Either id or version MUST be provided.",
      ),
    dryRun: z
      .preprocess(directMigrationNullToUndefined, z.boolean().optional())
      .describe(
        "If true, return the rollback SQL without executing (default: false)",
      ),
  })
  .strict();

const MigrationRollbackDirectPostPreprocessSchema = z
  .object({
    id: z.number().int("Migration ID must be a positive integer").min(1, "Migration ID must be a positive integer").optional(),
    version: z.string().max(100, "Version must be 100 characters or less").optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .superRefine(refineMigrationRollback);

/** Direct MCP handler-side validation schema for `sqlite_migration_rollback`. */
export const MigrationRollbackValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationRollbackDirectInput,
  INVALID_MIGRATION_ROLLBACK_DIRECT_INPUT,
  MigrationRollbackDirectPostPreprocessSchema,
);

const MigrationRollbackCodeModeBaseSchema = z
  .object({
    id: z.preprocess(
      coerceNumber,
      z
        .union([z.number(), z.string()])
        .refine((v) => v === undefined || typeof v === "number", {
          message: "Expected number, received string",
        })
        .optional(),
    ),
    version: z.string().max(100, "Version must be 100 characters or less").optional(),
    dryRun: z.preprocess(coerceBoolean, z.boolean().optional()),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_migration_rollback`. */
export const MigrationRollbackCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val: unknown) =>
      normalizeMigrationRollbackInput(unwrapMigrationCodeModeContainer(val)),
    INVALID_MIGRATION_CODE_MODE_INPUT,
    MigrationRollbackCodeModeBaseSchema.superRefine(refineMigrationRollback),
  );

// =============================================================================
// Types
// =============================================================================

export type MigrationRecordInput = z.infer<typeof MigrationRecordSchema>;
export type MigrationRecordValidationInput = z.infer<
  typeof MigrationRecordValidationSchema
>;
export type MigrationRecordCodeModeValidationInput = z.infer<
  typeof MigrationRecordCodeModeValidationSchema
>;
export type MigrationApplyInput = z.infer<typeof MigrationApplySchema>;
export type MigrationApplyValidationInput = z.infer<
  typeof MigrationApplyValidationSchema
>;
export type MigrationApplyCodeModeValidationInput = z.infer<
  typeof MigrationApplyCodeModeValidationSchema
>;
export type MigrationRollbackInput = z.infer<typeof MigrationRollbackSchema>;
export type MigrationRollbackValidationInput = z.infer<
  typeof MigrationRollbackValidationSchema
>;
export type MigrationRollbackCodeModeValidationInput = z.infer<
  typeof MigrationRollbackCodeModeValidationSchema
>;
