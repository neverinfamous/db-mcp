import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import {
  attachDetachDirectAliasField,
  attachDirectPathField,
  preprocessAttachDirectInput,
  preprocessDetachDirectInput,
} from "./attach-detach-direct-preprocess.js";
import {
  attachedAliasFieldSchema,
  attachPathFieldSchema,
  preprocessAttachDatabaseInput,
  preprocessDetachDatabaseInput,
} from "./attach-detach-preprocess.js";
import {
  backupDirectPathField,
  preprocessBackupDirectInput,
} from "./backup-analyze-direct-preprocess.js";
import {
  backupPathField,
  OptionalAdminString,
  preprocessBackupInput,
} from "./backup-analyze-preprocess.js";
import { OptionalAdminBoolean } from "./integrity-optimize-direct-preprocess.js";
import {
  preprocessRestoreDirectInput,
  preprocessVerifyBackupDirectInput,
  restoreDirectPathField,
  verifyDirectPathField,
} from "./restore-verify-direct-preprocess.js";
import {
  preprocessRestoreInput,
  preprocessVerifyBackupInput,
  RestoreAllowTriggersField,
  restorePathField,
  verifyPathField,
} from "./restore-verify-preprocess.js";
import {
  adminOutputPathField,
  preprocessSqlDumpInput,
} from "./vacuum-into-dump-preprocess.js";
import { vacuumSchemaField } from "./vacuum-preprocess.js";

export const BackupSchema = z
  .object({
    targetPath: OptionalAdminString.describe("Path for backup file"),
    backupPath: OptionalAdminString.describe("Alias for targetPath"),
    outputPath: OptionalAdminString.describe("Alias for targetPath"),
    filePath: OptionalAdminString.describe("Alias for targetPath"),
    filepath: OptionalAdminString.describe("Alias for targetPath"),
    path: OptionalAdminString.describe("Alias for targetPath"),
    file: OptionalAdminString.describe("Alias for targetPath"),
    destination: OptionalAdminString.describe("Alias for targetPath"),
    dest: OptionalAdminString.describe("Alias for targetPath"),
  })
  .strict();

export const BackupDirectPostPreprocessSchema = z
  .object({
    targetPath: backupDirectPathField.describe("Path for backup file"),
    backupPath: backupDirectPathField.optional().describe("Alias for targetPath"),
    outputPath: backupDirectPathField.optional().describe("Alias for targetPath"),
    filePath: backupDirectPathField.optional().describe("Alias for targetPath"),
    filepath: backupDirectPathField.optional().describe("Alias for targetPath"),
    path: backupDirectPathField.optional().describe("Alias for targetPath"),
    file: backupDirectPathField.optional().describe("Alias for targetPath"),
    destination: backupDirectPathField.optional().describe("Alias for targetPath"),
    dest: backupDirectPathField.optional().describe("Alias for targetPath"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_backup`. */
export const BackupValidationSchema = z.preprocess(
  preprocessBackupDirectInput,
  BackupDirectPostPreprocessSchema,
);

export const BackupPostPreprocessSchema = z
  .object({
    targetPath: backupPathField.describe("Path for backup file"),
    backupPath: backupPathField.optional().describe("Alias for targetPath"),
    outputPath: backupPathField.optional().describe("Alias for targetPath"),
    filePath: backupPathField.optional().describe("Alias for targetPath"),
    filepath: backupPathField.optional().describe("Alias for targetPath"),
    path: backupPathField.optional().describe("Alias for targetPath"),
    file: backupPathField.optional().describe("Alias for targetPath"),
    destination: backupPathField.optional().describe("Alias for targetPath"),
    dest: backupPathField.optional().describe("Alias for targetPath"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_backup`. */
export const BackupCodeModeValidationSchema = z.preprocess(
  preprocessBackupInput,
  BackupPostPreprocessSchema,
);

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
  .strict();

/** Direct MCP handler validation schema for `sqlite_restore`. */
export const RestoreValidationSchema = z.preprocess(
  preprocessRestoreDirectInput,
  RestoreDirectPostPreprocessSchema,
);

export const RestorePostPreprocessSchema = z
  .object({
    sourcePath: restorePathField.describe("Path to backup file to restore from"),
    backupPath: restorePathField.optional().describe("Alias for sourcePath"),
    targetPath: restorePathField.optional().describe("Alias for sourcePath"),
    outputPath: restorePathField.optional().describe("Alias for sourcePath"),
    filePath: restorePathField.optional().describe("Alias for sourcePath"),
    filepath: restorePathField.optional().describe("Alias for sourcePath"),
    path: restorePathField.optional().describe("Alias for sourcePath"),
    file: restorePathField.optional().describe("Alias for sourcePath"),
    source: restorePathField.optional().describe("Alias for sourcePath"),
    from: restorePathField.optional().describe("Alias for sourcePath"),
    backup: restorePathField.optional().describe("Alias for sourcePath"),
    allowTriggers: RestoreAllowTriggersField,
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_restore`. */
export const RestoreCodeModeValidationSchema = z.preprocess(
  preprocessRestoreInput,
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
  .strict();

/** Direct MCP handler validation schema for `sqlite_verify_backup`. */
export const VerifyBackupValidationSchema = z.preprocess(
  preprocessVerifyBackupDirectInput,
  VerifyBackupDirectPostPreprocessSchema,
);

export const VerifyBackupPostPreprocessSchema = z
  .object({
    backupPath: verifyPathField.describe("Path to backup file to verify"),
    sourcePath: verifyPathField.optional().describe("Alias for backupPath"),
    targetPath: verifyPathField.optional().describe("Alias for backupPath"),
    outputPath: verifyPathField.optional().describe("Alias for backupPath"),
    filePath: verifyPathField.optional().describe("Alias for backupPath"),
    filepath: verifyPathField.optional().describe("Alias for backupPath"),
    path: verifyPathField.optional().describe("Alias for backupPath"),
    file: verifyPathField.optional().describe("Alias for backupPath"),
    source: verifyPathField.optional().describe("Alias for backupPath"),
    backup: verifyPathField.optional().describe("Alias for backupPath"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_verify_backup`. */
export const VerifyBackupCodeModeValidationSchema = z.preprocess(
  preprocessVerifyBackupInput,
  VerifyBackupPostPreprocessSchema,
);

const ATTACH_FILEPATH_DESC =
  "Path to the database file to attach (use '' for unnamed temporary database, or ':memory:' for in-memory)";
const ATTACH_ALIAS_DESC =
  "Schema alias for the attached database (e.g., 'analytics')";
const DETACH_ALIAS_DESC =
  "Schema alias of the database to detach (cannot be 'main' or 'temp')";

export const AttachDatabaseSchema = z
  .object({
    filepath: OptionalAdminString.describe(ATTACH_FILEPATH_DESC),
    filePath: OptionalAdminString.describe("Alias for filepath"),
    file_path: OptionalAdminString.describe("Alias for filepath"),
    path: OptionalAdminString.describe("Alias for filepath"),
    file: OptionalAdminString.describe("Alias for filepath"),
    targetPath: OptionalAdminString.describe("Alias for filepath"),
    target_path: OptionalAdminString.describe("Alias for filepath"),
    sourcePath: OptionalAdminString.describe("Alias for filepath"),
    source_path: OptionalAdminString.describe("Alias for filepath"),
    alias: OptionalAdminString.describe(ATTACH_ALIAS_DESC),
    schema: OptionalAdminString.describe("Alias for alias"),
    database: OptionalAdminString.describe("Alias for alias"),
    db: OptionalAdminString.describe("Alias for alias"),
    name: OptionalAdminString.describe("Alias for alias"),
    target: OptionalAdminString.describe("Alias for alias"),
  })
  .strict();

export const AttachDatabaseDirectPostPreprocessSchema = z
  .object({
    filepath: attachDirectPathField.describe(ATTACH_FILEPATH_DESC),
    filePath: attachDirectPathField.optional().describe("Alias for filepath"),
    file_path: attachDirectPathField.optional().describe("Alias for filepath"),
    path: attachDirectPathField.optional().describe("Alias for filepath"),
    file: attachDirectPathField.optional().describe("Alias for filepath"),
    targetPath: attachDirectPathField.optional().describe("Alias for filepath"),
    target_path: attachDirectPathField.optional().describe("Alias for filepath"),
    sourcePath: attachDirectPathField.optional().describe("Alias for filepath"),
    source_path: attachDirectPathField.optional().describe("Alias for filepath"),
    alias: attachDetachDirectAliasField.describe(ATTACH_ALIAS_DESC),
    schema: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    database: attachDetachDirectAliasField
      .optional()
      .describe("Alias for alias"),
    db: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    name: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    target: attachDetachDirectAliasField.optional().describe("Alias for alias"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_attach_database`. */
export const AttachDatabaseValidationSchema = z.preprocess(
  preprocessAttachDirectInput,
  AttachDatabaseDirectPostPreprocessSchema,
);

export const AttachDatabasePostPreprocessSchema = z
  .object({
    filepath: attachPathFieldSchema.describe(ATTACH_FILEPATH_DESC),
    filePath: attachPathFieldSchema.optional().describe("Alias for filepath"),
    file_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
    path: attachPathFieldSchema.optional().describe("Alias for filepath"),
    file: attachPathFieldSchema.optional().describe("Alias for filepath"),
    targetPath: attachPathFieldSchema.optional().describe("Alias for filepath"),
    target_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
    sourcePath: attachPathFieldSchema.optional().describe("Alias for filepath"),
    source_path: attachPathFieldSchema.optional().describe("Alias for filepath"),
    alias: attachedAliasFieldSchema.describe(ATTACH_ALIAS_DESC),
    schema: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    database: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    db: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    name: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    target: attachedAliasFieldSchema.optional().describe("Alias for alias"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_attach_database`. */
export const AttachDatabaseCodeModeValidationSchema = z.preprocess(
  preprocessAttachDatabaseInput,
  AttachDatabasePostPreprocessSchema,
);

export const DetachDatabaseSchema = z
  .object({
    alias: OptionalAdminString.describe(DETACH_ALIAS_DESC),
    schema: OptionalAdminString.describe("Alias for alias"),
    database: OptionalAdminString.describe("Alias for alias"),
    db: OptionalAdminString.describe("Alias for alias"),
    name: OptionalAdminString.describe("Alias for alias"),
    target: OptionalAdminString.describe("Alias for alias"),
  })
  .strict();

export const DetachDatabaseDirectPostPreprocessSchema = z
  .object({
    alias: attachDetachDirectAliasField.describe(DETACH_ALIAS_DESC),
    schema: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    database: attachDetachDirectAliasField
      .optional()
      .describe("Alias for alias"),
    db: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    name: attachDetachDirectAliasField.optional().describe("Alias for alias"),
    target: attachDetachDirectAliasField.optional().describe("Alias for alias"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_detach_database`. */
export const DetachDatabaseValidationSchema = z.preprocess(
  preprocessDetachDirectInput,
  DetachDatabaseDirectPostPreprocessSchema,
);

export const DetachDatabasePostPreprocessSchema = z
  .object({
    alias: attachedAliasFieldSchema.describe(DETACH_ALIAS_DESC),
    schema: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    database: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    db: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    name: attachedAliasFieldSchema.optional().describe("Alias for alias"),
    target: attachedAliasFieldSchema.optional().describe("Alias for alias"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_detach_database`. */
export const DetachDatabaseCodeModeValidationSchema = z.preprocess(
  preprocessDetachDatabaseInput,
  DetachDatabasePostPreprocessSchema,
);

const DUMP_SCHEMA_DESC =
  "Specific schema to dump (e.g., 'main', 'temp', or an attached database name). Defaults to main.";
const DUMP_PATH_DESC =
  "Absolute path where the SQL text dump file will be written (e.g. '/path/to/dump.sql')";

export const SqlDumpSchema = z
  .object({
    schema: OptionalAdminString.describe(DUMP_SCHEMA_DESC),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    outputPath: OptionalAdminString.describe(DUMP_PATH_DESC),
    targetPath: OptionalAdminString.describe("Alias for outputPath"),
    backupPath: OptionalAdminString.describe("Alias for outputPath"),
    dumpPath: OptionalAdminString.describe("Alias for outputPath"),
    sqlPath: OptionalAdminString.describe("Alias for outputPath"),
    exportPath: OptionalAdminString.describe("Alias for outputPath"),
    filePath: OptionalAdminString.describe("Alias for outputPath"),
    filepath: OptionalAdminString.describe("Alias for outputPath"),
    path: OptionalAdminString.describe("Alias for outputPath"),
    file: OptionalAdminString.describe("Alias for outputPath"),
    destination: OptionalAdminString.describe("Alias for outputPath"),
    dest: OptionalAdminString.describe("Alias for outputPath"),
  })
  .strict();

export const SqlDumpPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField.optional().describe(DUMP_SCHEMA_DESC),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    outputPath: adminOutputPathField.describe(DUMP_PATH_DESC),
    targetPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    backupPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    dumpPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    sqlPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    exportPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filePath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filepath: adminOutputPathField.optional().describe("Alias for outputPath"),
    path: adminOutputPathField.optional().describe("Alias for outputPath"),
    file: adminOutputPathField.optional().describe("Alias for outputPath"),
    destination: adminOutputPathField.optional().describe("Alias for outputPath"),
    dest: adminOutputPathField.optional().describe("Alias for outputPath"),
  })
  .strict();

export const SqlDumpValidationSchema = z.preprocess(
  preprocessSqlDumpInput,
  SqlDumpPostPreprocessSchema,
);

export const BackupOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  sizeBytes: z.number().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  note: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const SqlDumpOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

export const RestoreOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  sourcePath: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  skippedTables: z.array(z.string()).optional(),
  note: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const VerifyBackupOutputSchema = z.object({
  success: z.boolean(),
  valid: z.boolean().optional(),
  pageCount: z.number().optional(),
  pageSize: z.number().optional(),
  integrity: z.enum(["ok", "errors_found"]).optional(),
  messages: z.array(z.string()).optional(),
  message: z.string().optional(),
  wasmLimitation: z.boolean().optional(),
  backupPath: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export const AttachDatabaseOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  alias: z.string().optional(),
  filepath: z.string().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

export const DetachDatabaseOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  alias: z.string().optional(),
}).extend(ErrorResponseFields.shape);

export type BackupInput = z.infer<typeof BackupValidationSchema>;
export type SqlDumpInput = z.infer<typeof SqlDumpValidationSchema>;
export type RestoreInput = z.infer<typeof RestoreValidationSchema>;
export type VerifyBackupInput = z.infer<typeof VerifyBackupValidationSchema>;
export type AttachDatabaseInput = z.infer<typeof AttachDatabaseValidationSchema>;
export type DetachDatabaseInput = z.infer<typeof DetachDatabaseValidationSchema>;

