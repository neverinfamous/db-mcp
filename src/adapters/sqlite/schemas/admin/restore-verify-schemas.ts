import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import { OptionalAdminBoolean } from "./integrity-optimize-direct-preprocess.js";
import {
  preprocessRestoreDirectInput,
  preprocessVerifyBackupDirectInput,
  restoreDirectPathField,
  verifyDirectPathField,
} from "./restore-verify-direct-preprocess.js";
import {
  OptionalRestoreAllowTriggersField,
  preprocessRestoreInput,
  preprocessVerifyBackupInput,
  rejectConflictingAllowTriggers,
  rejectConflictingPathAliases,
  RESTORE_PATH_ALIASES,
  RestoreAllowTriggersField,
  restorePathField,
  VERIFY_PATH_ALIASES,
  verifyPathField,
} from "./restore-verify-preprocess.js";

export const RestoreSchema = z
  .object({
    sourcePath: OptionalAdminString.describe("Path to backup file to restore from"),
    backupPath: OptionalAdminString.describe("Alias for sourcePath"),
    targetPath: OptionalAdminString.describe("Alias for sourcePath"),
    outputPath: OptionalAdminString.describe("Alias for sourcePath"),
    filePath: OptionalAdminString.describe("Alias for sourcePath"),
    filepath: OptionalAdminString.describe("Alias for sourcePath"),
    path: OptionalAdminString.describe("Alias for sourcePath"),
    file: OptionalAdminString.describe("Alias for sourcePath"),
    source: OptionalAdminString.describe("Alias for sourcePath"),
    from: OptionalAdminString.describe("Alias for sourcePath"),
    backup: OptionalAdminString.describe("Alias for sourcePath"),
    allowTriggers: OptionalAdminBoolean.describe(
      "If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted.",
    ),
  })
  .strict();

export const RestoreDirectPostPreprocessSchema = z
  .object({
    sourcePath: restoreDirectPathField.describe(
      "Path to backup file to restore from",
    ),
    backupPath: restoreDirectPathField
      .optional()
      .describe("Alias for sourcePath"),
    targetPath: restoreDirectPathField
      .optional()
      .describe("Alias for sourcePath"),
    outputPath: restoreDirectPathField
      .optional()
      .describe("Alias for sourcePath"),
    filePath: restoreDirectPathField
      .optional()
      .describe("Alias for sourcePath"),
    filepath: restoreDirectPathField
      .optional()
      .describe("Alias for sourcePath"),
    path: restoreDirectPathField.optional().describe("Alias for sourcePath"),
    file: restoreDirectPathField.optional().describe("Alias for sourcePath"),
    source: restoreDirectPathField.optional().describe("Alias for sourcePath"),
    from: restoreDirectPathField.optional().describe("Alias for sourcePath"),
    backup: restoreDirectPathField.optional().describe("Alias for sourcePath"),
    allowTriggers: z
      .boolean()
      .default(false)
      .describe(
        "If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted.",
      ),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPathAliases(data, ctx, "sourcePath", RESTORE_PATH_ALIASES);
  });

/** Direct MCP handler validation schema for `sqlite_restore`. */
export const RestoreValidationSchema = buildValidatedPreprocessSchema(
  preprocessRestoreDirectInput,
  INVALID_ADMIN_INPUT,
  RestoreDirectPostPreprocessSchema,
);

export const RestorePostPreprocessSchema = z
  .object({
    sourcePath: restorePathField.describe("Path to backup file to restore from"),
    source_path: restorePathField.optional().describe("Alias for sourcePath"),
    backupPath: restorePathField.optional().describe("Alias for sourcePath"),
    backup_path: restorePathField.optional().describe("Alias for sourcePath"),
    targetPath: restorePathField.optional().describe("Alias for sourcePath"),
    target_path: restorePathField.optional().describe("Alias for sourcePath"),
    outputPath: restorePathField.optional().describe("Alias for sourcePath"),
    output_path: restorePathField.optional().describe("Alias for sourcePath"),
    filePath: restorePathField.optional().describe("Alias for sourcePath"),
    file_path: restorePathField.optional().describe("Alias for sourcePath"),
    filepath: restorePathField.optional().describe("Alias for sourcePath"),
    path: restorePathField.optional().describe("Alias for sourcePath"),
    file: restorePathField.optional().describe("Alias for sourcePath"),
    source: restorePathField.optional().describe("Alias for sourcePath"),
    from: restorePathField.optional().describe("Alias for sourcePath"),
    backup: restorePathField.optional().describe("Alias for sourcePath"),
    allowTriggers: RestoreAllowTriggersField,
    allow_triggers: OptionalRestoreAllowTriggersField,
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPathAliases(data, ctx, "sourcePath", RESTORE_PATH_ALIASES);
    rejectConflictingAllowTriggers(data, ctx);
  });

/** Code Mode handler validation schema for `sqlite_restore`. */
export const RestoreCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessRestoreInput,
  INVALID_ADMIN_INPUT,
  RestorePostPreprocessSchema,
);

export const VerifyBackupSchema = z
  .object({
    backupPath: OptionalAdminString.describe("Path to backup file to verify"),
    sourcePath: OptionalAdminString.describe("Alias for backupPath"),
    targetPath: OptionalAdminString.describe("Alias for backupPath"),
    outputPath: OptionalAdminString.describe("Alias for backupPath"),
    filePath: OptionalAdminString.describe("Alias for backupPath"),
    filepath: OptionalAdminString.describe("Alias for backupPath"),
    path: OptionalAdminString.describe("Alias for backupPath"),
    file: OptionalAdminString.describe("Alias for backupPath"),
    source: OptionalAdminString.describe("Alias for backupPath"),
    backup: OptionalAdminString.describe("Alias for backupPath"),
  })
  .strict();

export const VerifyBackupDirectPostPreprocessSchema = z
  .object({
    backupPath: verifyDirectPathField.describe("Path to backup file to verify"),
    sourcePath: verifyDirectPathField
      .optional()
      .describe("Alias for backupPath"),
    targetPath: verifyDirectPathField
      .optional()
      .describe("Alias for backupPath"),
    outputPath: verifyDirectPathField
      .optional()
      .describe("Alias for backupPath"),
    filePath: verifyDirectPathField
      .optional()
      .describe("Alias for backupPath"),
    filepath: verifyDirectPathField
      .optional()
      .describe("Alias for backupPath"),
    path: verifyDirectPathField.optional().describe("Alias for backupPath"),
    file: verifyDirectPathField.optional().describe("Alias for backupPath"),
    source: verifyDirectPathField.optional().describe("Alias for backupPath"),
    backup: verifyDirectPathField.optional().describe("Alias for backupPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPathAliases(data, ctx, "backupPath", VERIFY_PATH_ALIASES);
  });

/** Direct MCP handler validation schema for `sqlite_verify_backup`. */
export const VerifyBackupValidationSchema = buildValidatedPreprocessSchema(
  preprocessVerifyBackupDirectInput,
  INVALID_ADMIN_INPUT,
  VerifyBackupDirectPostPreprocessSchema,
);

export const VerifyBackupPostPreprocessSchema = z
  .object({
    backupPath: verifyPathField.describe("Path to backup file to verify"),
    backup_path: verifyPathField.optional().describe("Alias for backupPath"),
    sourcePath: verifyPathField.optional().describe("Alias for backupPath"),
    source_path: verifyPathField.optional().describe("Alias for backupPath"),
    targetPath: verifyPathField.optional().describe("Alias for backupPath"),
    target_path: verifyPathField.optional().describe("Alias for backupPath"),
    outputPath: verifyPathField.optional().describe("Alias for backupPath"),
    output_path: verifyPathField.optional().describe("Alias for backupPath"),
    filePath: verifyPathField.optional().describe("Alias for backupPath"),
    file_path: verifyPathField.optional().describe("Alias for backupPath"),
    filepath: verifyPathField.optional().describe("Alias for backupPath"),
    path: verifyPathField.optional().describe("Alias for backupPath"),
    file: verifyPathField.optional().describe("Alias for backupPath"),
    source: verifyPathField.optional().describe("Alias for backupPath"),
    backup: verifyPathField.optional().describe("Alias for backupPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPathAliases(data, ctx, "backupPath", VERIFY_PATH_ALIASES);
  });

/** Code Mode handler validation schema for `sqlite_verify_backup`. */
export const VerifyBackupCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessVerifyBackupInput,
  INVALID_ADMIN_INPUT,
  VerifyBackupPostPreprocessSchema,
);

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

export type RestoreInput = z.infer<typeof RestoreValidationSchema>;
export type VerifyBackupInput = z.infer<typeof VerifyBackupValidationSchema>;
