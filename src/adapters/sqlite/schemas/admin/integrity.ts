import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  analyzeDirectSchemaField,
  analyzeDirectTableField,
} from "./backup-analyze-direct-preprocess.js";
import {
  analyzeSchemaField,
  analyzeTableField,
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import {
  INTEGRITY_DIRECT_CONFLICT_GROUPS,
  integrityDirectMaxErrorsField,
  OptionalAdminBoolean,
  OptionalAdminIntegrityMaxErrors,
  preprocessIntegrityCheckDirectInput,
} from "./integrity-optimize-direct-preprocess.js";
import {
  INTEGRITY_CONFLICT_GROUPS,
  OptionalIntegrityMaxErrors,
  OptionalOptimizeBoolean,
  preprocessIntegrityCheckInput,
} from "./integrity-optimize-preprocess.js";
import {
  preprocessIndexStatsDirectInput,
  preprocessIndexStatsInput,
  rejectConflictingIndexStatsAliases,
} from "./index-stats-preprocess.js";
import { rejectConflictingPragmaAliases } from "./pragma-preprocess.js";

const IndexColumnSchema = z.object({
  name: z.string(),
  seqno: z.number(),
});

const IndexStatsEntrySchema = z.object({
  schema: z.string(),
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean(),
  columns: z.array(IndexColumnSchema),
});

export const IntegrityCheckSchema = z
  .object({
    tableName: OptionalAdminString.describe(
      "Specific table to check (default: all tables)",
    ),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(
      "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    maxErrors: OptionalAdminIntegrityMaxErrors.describe(
      "Maximum errors to report (default: 100)",
    ),
    limit: OptionalAdminIntegrityMaxErrors.describe("Alias for maxErrors"),
    max: OptionalAdminIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxResults: OptionalAdminIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalAdminIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict();

export const IntegrityCheckDirectPostPreprocessSchema = z
  .object({
    tableName: analyzeDirectTableField
      .optional()
      .describe("Specific table to check (default: all tables)"),
    table: analyzeDirectTableField.optional().describe("Alias for tableName"),
    tbl: analyzeDirectTableField.optional().describe("Alias for tableName"),
    target: analyzeDirectTableField.optional().describe("Alias for tableName"),
    name: analyzeDirectTableField.optional().describe("Alias for tableName"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    maxErrors: integrityDirectMaxErrorsField
      .default(100)
      .describe("Maximum errors to report (default: 100)"),
    limit: integrityDirectMaxErrorsField
      .optional()
      .describe("Alias for maxErrors"),
    max: integrityDirectMaxErrorsField
      .optional()
      .describe("Alias for maxErrors"),
    maxResults: integrityDirectMaxErrorsField
      .optional()
      .describe("Alias for maxErrors"),
    maxRows: integrityDirectMaxErrorsField
      .optional()
      .describe("Alias for maxErrors"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, INTEGRITY_DIRECT_CONFLICT_GROUPS);
  });

/** Direct MCP handler validation schema for `sqlite_integrity_check`. */
export const IntegrityCheckValidationSchema = buildValidatedPreprocessSchema(
  preprocessIntegrityCheckDirectInput,
  INVALID_ADMIN_INPUT,
  IntegrityCheckDirectPostPreprocessSchema,
);

export const IntegrityCheckPostPreprocessSchema = z
  .object({
    tableName: analyzeTableField
      .optional()
      .describe("Specific table to check (default: all tables)"),
    table: analyzeTableField.optional().describe("Alias for tableName"),
    table_name: analyzeTableField.optional().describe("Alias for tableName"),
    tbl: analyzeTableField.optional().describe("Alias for tableName"),
    target: analyzeTableField.optional().describe("Alias for tableName"),
    name: analyzeTableField.optional().describe("Alias for tableName"),
    schema: analyzeSchemaField
      .optional()
      .describe(
        "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    maxErrors: OptionalIntegrityMaxErrors.default(100).describe(
      "Maximum errors to report (default: 100)",
    ),
    limit: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max_errors: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxResults: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max_results: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max_rows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, INTEGRITY_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_integrity_check`. */
export const IntegrityCheckCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessIntegrityCheckInput,
  INVALID_ADMIN_INPUT,
  IntegrityCheckPostPreprocessSchema,
);

export const IndexStatsSchema = z
  .object({
    table: OptionalAdminString.describe(
      "Filter indexes by table name (default: all tables)",
    ),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to query index statistics from (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    excludeSystemIndexes: OptionalAdminBoolean.describe(
      "Exclude system indexes including SpatiaLite and SQLite autoindexes (default: true). Set to false to include all indexes.",
    ),
    excludeSystem: OptionalAdminBoolean.describe(
      "Alias for excludeSystemIndexes",
    ),
    includeSystemIndexes: OptionalAdminBoolean.describe(
      "Include system indexes including SpatiaLite and SQLite autoindexes (inverted alias for excludeSystemIndexes).",
    ),
    includeSystem: OptionalAdminBoolean.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
  })
  .strict();

export const IndexStatsDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Filter indexes by table name (default: all tables)"),
    tableName: analyzeDirectTableField.optional().describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: analyzeDirectSchemaField
      .optional()
      .describe(
        "Specific schema to query index statistics from (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    db: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    alias: analyzeDirectSchemaField.optional().describe("Alias for schema"),
    excludeSystemIndexes: z
      .boolean()
      .default(true)
      .describe(
        "Exclude system indexes including SpatiaLite and SQLite autoindexes (default: true). Set to false to include all indexes.",
      ),
    excludeSystem: z
      .boolean()
      .optional()
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .boolean()
      .optional()
      .describe(
        "Include system indexes including SpatiaLite and SQLite autoindexes (inverted alias for excludeSystemIndexes).",
      ),
    includeSystem: z
      .boolean()
      .optional()
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingIndexStatsAliases(data, ctx, false);
  });

/** Direct MCP handler validation schema for `sqlite_index_stats`. */
export const IndexStatsValidationSchema = buildValidatedPreprocessSchema(
  preprocessIndexStatsDirectInput,
  INVALID_ADMIN_INPUT,
  IndexStatsDirectPostPreprocessSchema,
);

export const IndexStatsPostPreprocessSchema = z
  .object({
    table: analyzeTableField
      .optional()
      .describe("Filter indexes by table name (default: all tables)"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
    table_name: analyzeTableField.optional().describe("Alias for table"),
    tbl: analyzeTableField.optional().describe("Alias for table"),
    target: analyzeTableField.optional().describe("Alias for table"),
    name: analyzeTableField.optional().describe("Alias for table"),
    schema: analyzeSchemaField
      .optional()
      .describe(
        "Specific schema to query index statistics from (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    excludeSystemIndexes: OptionalOptimizeBoolean.default(true).describe(
      "Exclude system indexes including SpatiaLite and SQLite autoindexes (default: true). Set to false to include all indexes.",
    ),
    excludeSystem: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemIndexes",
    ),
    exclude_system: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemIndexes",
    ),
    exclude_system_indexes: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemIndexes",
    ),
    includeSystemIndexes: OptionalOptimizeBoolean.describe(
      "Include system indexes including SpatiaLite and SQLite autoindexes (inverted alias for excludeSystemIndexes).",
    ),
    include_system_indexes: OptionalOptimizeBoolean.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
    includeSystem: OptionalOptimizeBoolean.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
    include_system: OptionalOptimizeBoolean.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingIndexStatsAliases(data, ctx, true);
  });

/** Code Mode handler validation schema for `sqlite_index_stats`. */
export const IndexStatsCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessIndexStatsInput,
  INVALID_ADMIN_INPUT,
  IndexStatsPostPreprocessSchema,
);

export const IntegrityCheckOutputSchema = z
  .object({
    success: z.boolean(),
    integrity: z.enum(["ok", "errors_found"]).optional(),
    errorCount: z.number().optional(),
    messages: z.array(z.string()).optional(),
  })
  .extend(ErrorResponseFields.shape);

export const IndexStatsOutputSchema = z
  .object({
    success: z.boolean(),
    indexes: z.array(IndexStatsEntrySchema).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type IntegrityCheckInput = z.infer<typeof IntegrityCheckValidationSchema>;

export type IndexStatsInput = z.infer<typeof IndexStatsValidationSchema>;

