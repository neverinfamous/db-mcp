import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import {
  analyzeSchemaField,
  analyzeTableField,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import {
  OptionalIntegrityMaxErrors,
  OptionalOptimizeBoolean,
  preprocessIndexStatsInput,
  preprocessIntegrityCheckInput,
} from "./integrity-optimize-preprocess.js";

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
    maxErrors: OptionalIntegrityMaxErrors.describe(
      "Maximum errors to report (default: 100)",
    ),
    limit: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxResults: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict();

export const IntegrityCheckPostPreprocessSchema = z
  .object({
    tableName: analyzeTableField
      .optional()
      .describe("Specific table to check (default: all tables)"),
    table: analyzeTableField.optional().describe("Alias for tableName"),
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
    maxResults: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict();

export const IntegrityCheckValidationSchema = z.preprocess(
  preprocessIntegrityCheckInput,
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
    excludeSystemIndexes: OptionalOptimizeBoolean.describe(
      "Exclude system indexes including SpatiaLite and SQLite autoindexes (default: true). Set to false to include all indexes.",
    ),
    excludeSystem: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemIndexes",
    ),
    includeSystemIndexes: OptionalOptimizeBoolean.describe(
      "Include system indexes including SpatiaLite and SQLite autoindexes (inverted alias for excludeSystemIndexes).",
    ),
    includeSystem: OptionalOptimizeBoolean.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
  })
  .strict();

export const IndexStatsPostPreprocessSchema = z
  .object({
    table: analyzeTableField
      .optional()
      .describe("Filter indexes by table name (default: all tables)"),
    tableName: analyzeTableField.optional().describe("Alias for table"),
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
  })
  .strict();

export const IndexStatsValidationSchema = z.preprocess(
  preprocessIndexStatsInput,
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

