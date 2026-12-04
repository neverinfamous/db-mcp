import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { analyzeDirectSchemaField } from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import { rejectConflictingPragmaAliases } from "./pragma-preprocess.js";
import {
  DUMP_DIRECT_CONFLICT_GROUPS,
  outputDirectPathField,
  preprocessSqlDumpDirectInput,
  preprocessVacuumIntoDirectInput,
  VACUUM_INTO_DIRECT_CONFLICT_GROUPS,
} from "./vacuum-into-dump-direct-preprocess.js";
import {
  adminOutputPathField,
  DUMP_CONFLICT_GROUPS,
  preprocessSqlDumpInput,
  preprocessVacuumIntoInput,
  VACUUM_INTO_CONFLICT_GROUPS,
} from "./vacuum-into-dump-preprocess.js";
import { vacuumSchemaField } from "./vacuum-preprocess.js";

const VACUUM_INTO_SCHEMA_DESC =
  "Specific schema to vacuum into (e.g., 'main' or an attached database name). Defaults to main.";
const VACUUM_INTO_PATH_DESC =
  "Path for the output database file. Creates a compacted copy of the database.";

const DUMP_SCHEMA_DESC =
  "Specific schema to dump (e.g., 'main', 'temp', or an attached database name). Defaults to main.";
const DUMP_PATH_DESC =
  "Absolute path where the SQL text dump file will be written (e.g. '/path/to/dump.sql')";

export const VacuumIntoCopySchema = z
  .object({
    schema: OptionalAdminString.describe(VACUUM_INTO_SCHEMA_DESC),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    outputPath: OptionalAdminString.describe(VACUUM_INTO_PATH_DESC),
    targetPath: OptionalAdminString.describe("Alias for outputPath"),
    backupPath: OptionalAdminString.describe("Alias for outputPath"),
    filePath: OptionalAdminString.describe("Alias for outputPath"),
    filepath: OptionalAdminString.describe("Alias for outputPath"),
    path: OptionalAdminString.describe("Alias for outputPath"),
    file: OptionalAdminString.describe("Alias for outputPath"),
    destination: OptionalAdminString.describe("Alias for outputPath"),
    dest: OptionalAdminString.describe("Alias for outputPath"),
  })
  .strict();

export const VacuumIntoCopyDirectPostPreprocessSchema = z
  .object({
    schema: analyzeDirectSchemaField
      .optional()
      .describe(VACUUM_INTO_SCHEMA_DESC),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    outputPath: outputDirectPathField.describe(VACUUM_INTO_PATH_DESC),
    targetPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    backupPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    filePath: outputDirectPathField.optional().describe("Alias for outputPath"),
    filepath: outputDirectPathField.optional().describe("Alias for outputPath"),
    path: outputDirectPathField.optional().describe("Alias for outputPath"),
    file: outputDirectPathField.optional().describe("Alias for outputPath"),
    destination: outputDirectPathField.optional().describe("Alias for outputPath"),
    dest: outputDirectPathField.optional().describe("Alias for outputPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      VACUUM_INTO_DIRECT_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_vacuum_into`. */
export const VacuumIntoCopyValidationSchema = buildValidatedPreprocessSchema(
  preprocessVacuumIntoDirectInput,
  INVALID_ADMIN_INPUT,
  VacuumIntoCopyDirectPostPreprocessSchema,
);

export const VacuumIntoCopyPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField.optional().describe(VACUUM_INTO_SCHEMA_DESC),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    outputPath: adminOutputPathField.describe(VACUUM_INTO_PATH_DESC),
    output_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    targetPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    target_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    backupPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    backup_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    filePath: adminOutputPathField.optional().describe("Alias for outputPath"),
    file_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    filepath: adminOutputPathField.optional().describe("Alias for outputPath"),
    path: adminOutputPathField.optional().describe("Alias for outputPath"),
    file: adminOutputPathField.optional().describe("Alias for outputPath"),
    destination: adminOutputPathField.optional().describe("Alias for outputPath"),
    dest: adminOutputPathField.optional().describe("Alias for outputPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, VACUUM_INTO_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_vacuum_into`. */
export const VacuumIntoCopyCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessVacuumIntoInput,
    INVALID_ADMIN_INPUT,
    VacuumIntoCopyPostPreprocessSchema,
  );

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

export const SqlDumpDirectPostPreprocessSchema = z
  .object({
    schema: analyzeDirectSchemaField.optional().describe(DUMP_SCHEMA_DESC),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    outputPath: outputDirectPathField.describe(DUMP_PATH_DESC),
    targetPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    backupPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    dumpPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    sqlPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    exportPath: outputDirectPathField.optional().describe("Alias for outputPath"),
    filePath: outputDirectPathField.optional().describe("Alias for outputPath"),
    filepath: outputDirectPathField.optional().describe("Alias for outputPath"),
    path: outputDirectPathField.optional().describe("Alias for outputPath"),
    file: outputDirectPathField.optional().describe("Alias for outputPath"),
    destination: outputDirectPathField.optional().describe("Alias for outputPath"),
    dest: outputDirectPathField.optional().describe("Alias for outputPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, DUMP_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_dump`. */
export const SqlDumpValidationSchema = buildValidatedPreprocessSchema(
  preprocessSqlDumpDirectInput,
  INVALID_ADMIN_INPUT,
  SqlDumpDirectPostPreprocessSchema,
);

export const SqlDumpPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField.optional().describe(DUMP_SCHEMA_DESC),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    outputPath: adminOutputPathField.describe(DUMP_PATH_DESC),
    output_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    targetPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    target_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    backupPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    backup_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    dumpPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    dump_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    sqlPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    sql_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    exportPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    export_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    filePath: adminOutputPathField.optional().describe("Alias for outputPath"),
    file_path: adminOutputPathField.optional().describe("Alias for outputPath"),
    filepath: adminOutputPathField.optional().describe("Alias for outputPath"),
    path: adminOutputPathField.optional().describe("Alias for outputPath"),
    file: adminOutputPathField.optional().describe("Alias for outputPath"),
    destination: adminOutputPathField.optional().describe("Alias for outputPath"),
    dest: adminOutputPathField.optional().describe("Alias for outputPath"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, DUMP_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_dump`. */
export const SqlDumpCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessSqlDumpInput,
  INVALID_ADMIN_INPUT,
  SqlDumpPostPreprocessSchema,
);

export const SqlDumpOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    path: z.string().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type VacuumIntoCopyInput = z.infer<typeof VacuumIntoCopyValidationSchema>;
export type SqlDumpInput = z.infer<typeof SqlDumpValidationSchema>;
