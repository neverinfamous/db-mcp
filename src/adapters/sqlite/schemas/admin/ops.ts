import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import {
  analyzeDirectSchemaField,
  analyzeDirectTableField,
  preprocessAnalyzeDirectInput,
} from "./backup-analyze-direct-preprocess.js";
import {
  analyzeSchemaField,
  analyzeTableField,
  OptionalAdminString,
  preprocessAnalyzeInput,
} from "./backup-analyze-preprocess.js";
import {
  OptionalAdminBoolean,
  preprocessOptimizeDirectInput,
} from "./integrity-optimize-direct-preprocess.js";
import {
  OptionalOptimizeBoolean,
  preprocessOptimizeInput,
} from "./integrity-optimize-preprocess.js";
import {
  coerceNullWalAction,
  coerceNullWalCheckpointMode,
  preprocessReindexInput,
  preprocessWalInput,
  reindexSchemaField,
  reindexTargetField,
  walActionField,
  walCheckpointModeField,
  walSchemaField,
} from "./reindex-wal-preprocess.js";
import {
  adminOutputPathField,
  preprocessVacuumIntoInput,
} from "./vacuum-into-dump-preprocess.js";
import {
  preprocessVacuumInput,
  VacuumAnalyzeField,
  vacuumSchemaField,
} from "./vacuum-preprocess.js";
import { preprocessVacuumDirectInput } from "./vacuum-direct-preprocess.js";

export const AnalyzeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to analyze (default: all)"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const AnalyzeDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Specific table or index to analyze (default: all)"),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    index: analyzeDirectTableField.optional().describe("Alias for table"),
    indexName: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_analyze`. */
export const AnalyzeValidationSchema = z.preprocess(
  preprocessAnalyzeDirectInput,
  AnalyzeDirectPostPreprocessSchema,
);

export const AnalyzePostPreprocessSchema = z
  .object({
    table: analyzeTableField.optional().describe("Specific table or index to analyze (default: all)"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
    tbl: analyzeTableField.optional().describe("Alias for table"),
    target: analyzeTableField.optional().describe("Alias for table"),
    index: analyzeTableField.optional().describe("Alias for table"),
    indexName: analyzeTableField.optional().describe("Alias for table"),
    name: analyzeTableField.optional().describe("Alias for table"),
    schema: analyzeSchemaField
      .optional()
      .describe("Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name)."),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_analyze`. */
export const AnalyzeCodeModeValidationSchema = z.preprocess(
  preprocessAnalyzeInput,
  AnalyzePostPreprocessSchema,
);

export const OptimizeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to optimize"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    reindex: OptionalAdminBoolean.describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalAdminBoolean.describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict();

export const OptimizeDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Specific table or index to optimize"),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    index: analyzeDirectTableField.optional().describe("Alias for table"),
    indexName: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    reindex: z
      .boolean()
      .default(false)
      .describe("Whether to reindex the database or table (default: false)"),
    analyze: z
      .boolean()
      .default(true)
      .describe("Whether to run ANALYZE (default: true)"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_optimize`. */
export const OptimizeValidationSchema = z.preprocess(
  preprocessOptimizeDirectInput,
  OptimizeDirectPostPreprocessSchema,
);

export const OptimizePostPreprocessSchema = z
  .object({
    table: analyzeTableField.optional().describe("Specific table or index to optimize"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
    tbl: analyzeTableField.optional().describe("Alias for table"),
    target: analyzeTableField.optional().describe("Alias for table"),
    index: analyzeTableField.optional().describe("Alias for table"),
    indexName: analyzeTableField.optional().describe("Alias for table"),
    name: analyzeTableField.optional().describe("Alias for table"),
    schema: analyzeSchemaField
      .optional()
      .describe(
        "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    reindex: OptionalOptimizeBoolean.default(false).describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalOptimizeBoolean.default(true).describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_optimize`. */
export const OptimizeCodeModeValidationSchema = z.preprocess(
  preprocessOptimizeInput,
  OptimizePostPreprocessSchema,
);

export const VacuumSchema = z
  .object({
    schema: OptionalAdminString.describe(
      "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    analyze: OptionalAdminBoolean.describe("Run ANALYZE after VACUUM"),
  })
  .strict();

export const VacuumDirectPostPreprocessSchema = z
  .object({
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    analyze: z.boolean().default(true).describe("Run ANALYZE after VACUUM"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_vacuum`. */
export const VacuumValidationSchema = z.preprocess(
  preprocessVacuumDirectInput,
  VacuumDirectPostPreprocessSchema,
);

export const VacuumPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField
      .optional()
      .describe(
        "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
      ),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    analyze: VacuumAnalyzeField.describe("Run ANALYZE after VACUUM"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_vacuum`. */
export const VacuumCodeModeValidationSchema = z.preprocess(
  preprocessVacuumInput,
  VacuumPostPreprocessSchema,
);

const VACUUM_INTO_SCHEMA_DESC =
  "Specific schema to vacuum into (e.g., 'main' or an attached database name). Defaults to main.";
const VACUUM_INTO_PATH_DESC =
  "Path for the output database file. Creates a compacted copy of the database.";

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

export const VacuumIntoCopyPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField.optional().describe(VACUUM_INTO_SCHEMA_DESC),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    outputPath: adminOutputPathField.describe(VACUUM_INTO_PATH_DESC),
    targetPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    backupPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filePath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filepath: adminOutputPathField.optional().describe("Alias for outputPath"),
    path: adminOutputPathField.optional().describe("Alias for outputPath"),
    file: adminOutputPathField.optional().describe("Alias for outputPath"),
    destination: adminOutputPathField.optional().describe("Alias for outputPath"),
    dest: adminOutputPathField.optional().describe("Alias for outputPath"),
  })
  .strict();

export const VacuumIntoCopyValidationSchema = z.preprocess(
  preprocessVacuumIntoInput,
  VacuumIntoCopyPostPreprocessSchema,
);

export const VacuumOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  sizeChange: z.object({ before: z.number(), after: z.number(), saved: z.number() }).optional(),
}).extend(ErrorResponseFields.shape);

export const AnalyzeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  tablesAnalyzed: z.number().optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export const OptimizeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  operations: z.array(z.string()).optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export const VacuumIntoCopyOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  outputPath: z.string().optional(),
  sizeBytes: z.number().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

export const ReindexSchema = z
  .object({
    target: OptionalAdminString.describe(
      "Index name, table name, or collation name to reindex. Omit to reindex the entire database.",
    ),
    table: OptionalAdminString.describe("Alias for target"),
    tableName: OptionalAdminString.describe("Alias for target"),
    tbl: OptionalAdminString.describe("Alias for target"),
    index: OptionalAdminString.describe("Alias for target"),
    indexName: OptionalAdminString.describe("Alias for target"),
    name: OptionalAdminString.describe("Alias for target"),
    collation: OptionalAdminString.describe("Alias for target"),
    schema: OptionalAdminString.describe(
      "Specific schema to reindex within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const ReindexPostPreprocessSchema = z
  .object({
    target: reindexTargetField
      .optional()
      .describe(
        "Index name, table name, or collation name to reindex. Omit to reindex the entire database.",
      ),
    table: reindexTargetField.optional().describe("Alias for target"),
    tableName: reindexTargetField.optional().describe("Alias for target"),
    tbl: reindexTargetField.optional().describe("Alias for target"),
    index: reindexTargetField.optional().describe("Alias for target"),
    indexName: reindexTargetField.optional().describe("Alias for target"),
    name: reindexTargetField.optional().describe("Alias for target"),
    collation: reindexTargetField.optional().describe("Alias for target"),
    schema: reindexSchemaField
      .optional()
      .describe(
        "Specific schema to reindex within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: reindexSchemaField.optional().describe("Alias for schema"),
    db: reindexSchemaField.optional().describe("Alias for schema"),
    alias: reindexSchemaField.optional().describe("Alias for schema"),
  })
  .strict();

export const ReindexValidationSchema = z.preprocess(
  preprocessReindexInput,
  ReindexPostPreprocessSchema,
);

export const ReindexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

const walSchemaDesc =
  "Specific schema to manage WAL for (e.g., 'main' or an attached database name). Defaults to all attached databases for checkpoint, and 'main' for others.";
const walActionDesc =
  "WAL action: 'status' = check journal_mode, 'enable' = switch to WAL, 'disable' = switch to DELETE (default journal mode), 'checkpoint' = force WAL checkpoint";
const walCheckpointModeDesc =
  "Checkpoint mode (only used with 'checkpoint' action). PASSIVE = checkpoint without blocking readers (default). FULL = wait for readers to finish. RESTART = same as FULL but restart WAL file. TRUNCATE = same as RESTART but truncate WAL file to zero bytes.";

export const WalSchema = z
  .object({
    schema: OptionalAdminString.describe(walSchemaDesc),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    action: z
      .preprocess(
        coerceNullWalAction,
        z.enum(["status", "enable", "disable", "checkpoint"]).optional(),
      )
      .describe(walActionDesc),
    operation: z
      .preprocess(
        coerceNullWalAction,
        z.enum(["status", "enable", "disable", "checkpoint"]).optional(),
      )
      .describe("Alias for action"),
    checkpointMode: z
      .preprocess(
        coerceNullWalCheckpointMode,
        z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]).optional(),
      )
      .describe(walCheckpointModeDesc),
    mode: z
      .preprocess(
        coerceNullWalCheckpointMode,
        z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]).optional(),
      )
      .describe("Alias for checkpointMode"),
  })
  .strict();

export const WalPostPreprocessSchema = z
  .object({
    schema: walSchemaField.optional().describe(walSchemaDesc),
    database: walSchemaField.optional().describe("Alias for schema"),
    alias: walSchemaField.optional().describe("Alias for schema"),
    db: walSchemaField.optional().describe("Alias for schema"),
    action: walActionField.describe(walActionDesc),
    operation: walActionField.optional().describe("Alias for action"),
    checkpointMode: walCheckpointModeField
      .optional()
      .default("PASSIVE")
      .describe(walCheckpointModeDesc),
    mode: walCheckpointModeField.optional().describe("Alias for checkpointMode"),
  })
  .strict();

export const WalValidationSchema = z.preprocess(
  preprocessWalInput,
  WalPostPreprocessSchema,
);

export const WalOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    journalMode: z.string().optional(),
    previousMode: z.string().optional(),
    walPages: z.number().optional(),
    checkpointedPages: z.number().optional(),
    busy: z.boolean().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type AnalyzeInput = z.infer<typeof AnalyzeValidationSchema>;
export type OptimizeInput = z.infer<typeof OptimizeValidationSchema>;
export type VacuumInput = z.infer<typeof VacuumValidationSchema>;
export type VacuumIntoCopyInput = z.infer<typeof VacuumIntoCopyValidationSchema>;
export type ReindexInput = z.infer<typeof ReindexValidationSchema>;
export type WalInput = z.infer<typeof WalValidationSchema>;


