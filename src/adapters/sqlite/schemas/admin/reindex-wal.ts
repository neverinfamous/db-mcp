import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { analyzeDirectSchemaField } from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import {
  preprocessReindexDirectInput,
  preprocessWalDirectInput,
  REINDEX_DIRECT_CONFLICT_GROUPS,
  reindexDirectTargetField,
  WAL_DIRECT_CONFLICT_GROUPS,
  walDirectSchemaField,
} from "./reindex-wal-direct-preprocess.js";
import {
  preprocessReindexInput,
  preprocessWalInput,
  REINDEX_CONFLICT_GROUPS,
  reindexSchemaField,
  reindexTargetField,
  WAL_CONFLICT_GROUPS,
  walActionField,
  walCheckpointModeField,
  walSchemaField,
} from "./reindex-wal-preprocess.js";
import { rejectConflictingPragmaAliases } from "./pragma-preprocess.js";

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

export const ReindexDirectPostPreprocessSchema = z
  .object({
    target: reindexDirectTargetField
      .optional()
      .describe(
        "Index name, table name, or collation name to reindex. Omit to reindex the entire database.",
      ),
    table: reindexDirectTargetField.optional().describe("Alias for target"),
    tableName: reindexDirectTargetField.optional().describe("Alias for target"),
    tbl: reindexDirectTargetField.optional().describe("Alias for target"),
    index: reindexDirectTargetField.optional().describe("Alias for target"),
    indexName: reindexDirectTargetField.optional().describe("Alias for target"),
    name: reindexDirectTargetField.optional().describe("Alias for target"),
    collation: reindexDirectTargetField.optional().describe("Alias for target"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to reindex within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, REINDEX_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_reindex`. */
export const ReindexValidationSchema = buildValidatedPreprocessSchema(
  preprocessReindexDirectInput,
  INVALID_ADMIN_INPUT,
  ReindexDirectPostPreprocessSchema,
);

export const ReindexPostPreprocessSchema = z
  .object({
    target: reindexTargetField
      .optional()
      .describe(
        "Index name, table name, or collation name to reindex. Omit to reindex the entire database.",
      ),
    table: reindexTargetField.optional().describe("Alias for target"),
    tableName: reindexTargetField.optional().describe("Alias for target"),
    table_name: reindexTargetField.optional().describe("Alias for target"),
    tbl: reindexTargetField.optional().describe("Alias for target"),
    index: reindexTargetField.optional().describe("Alias for target"),
    indexName: reindexTargetField.optional().describe("Alias for target"),
    index_name: reindexTargetField.optional().describe("Alias for target"),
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
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, REINDEX_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_reindex`. */
export const ReindexCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessReindexInput,
  INVALID_ADMIN_INPUT,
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

const WAL_ACTION_ENUM = z.enum(["status", "enable", "disable", "checkpoint"]);
const WAL_MODE_ENUM = z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]);

export const WalSchema = z
  .object({
    schema: OptionalAdminString.describe(walSchemaDesc),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    action: z
      .preprocess(nullToUndefined, WAL_ACTION_ENUM.optional())
      .describe(walActionDesc),
    operation: z
      .preprocess(nullToUndefined, WAL_ACTION_ENUM.optional())
      .describe("Alias for action"),
    checkpointMode: z
      .preprocess(nullToUndefined, WAL_MODE_ENUM.optional())
      .describe(walCheckpointModeDesc),
    mode: z
      .preprocess(nullToUndefined, WAL_MODE_ENUM.optional())
      .describe("Alias for checkpointMode"),
  })
  .strict();

export const WalDirectPostPreprocessSchema = z
  .object({
    schema: walDirectSchemaField.optional().describe(walSchemaDesc),
    database: walDirectSchemaField.optional().describe("Alias for schema"),
    alias: walDirectSchemaField.optional().describe("Alias for schema"),
    db: walDirectSchemaField.optional().describe("Alias for schema"),
    action: WAL_ACTION_ENUM.describe(walActionDesc),
    operation: WAL_ACTION_ENUM.optional().describe("Alias for action"),
    checkpointMode: WAL_MODE_ENUM.default("PASSIVE").describe(
      walCheckpointModeDesc,
    ),
    mode: WAL_MODE_ENUM.optional().describe("Alias for checkpointMode"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, WAL_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_wal`. */
export const WalValidationSchema = buildValidatedPreprocessSchema(
  preprocessWalDirectInput,
  INVALID_ADMIN_INPUT,
  WalDirectPostPreprocessSchema,
);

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
    checkpoint_mode: walCheckpointModeField
      .optional()
      .describe("Alias for checkpointMode"),
    mode: walCheckpointModeField.optional().describe("Alias for checkpointMode"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, WAL_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_wal`. */
export const WalCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessWalInput,
  INVALID_ADMIN_INPUT,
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

export type ReindexInput = z.infer<typeof ReindexValidationSchema>;
export type WalInput = z.infer<typeof WalValidationSchema>;
