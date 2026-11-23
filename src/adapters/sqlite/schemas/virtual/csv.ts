/**
 * CSV Virtual Table Input Schemas (Dual-Schema Architecture)
 *
 * Registration schemas (`CreateCsvTableSchema`, `AnalyzeCsvSchemaSchema`) are
 * pure top-level `.strict()` `ZodObject`s so `McpServer` `tools/list` emits full
 * JSON Schema property types, bounds, and descriptions. Direct MCP handler
 * validation (`*ValidationSchema`) enforces literal plain objects and documented
 * aliases without Code Mode coercions, while Code Mode handler validation
 * (`*CodeModeValidationSchema`) preserves container/quote/snake_case heuristics.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "../admin/backup-analyze-preprocess.js";
import { OptionalAdminBoolean } from "../admin/integrity-optimize-direct-preprocess.js";
import { rejectConflictingPragmaAliases } from "../admin/pragma-preprocess.js";
import {
  ANALYZE_CSV_CONFLICT_GROUPS,
  CREATE_CSV_CONFLICT_GROUPS,
} from "./csv-conflict-helpers.js";
import {
  ANALYZE_CSV_DIRECT_CONFLICT_GROUPS,
  CREATE_CSV_DIRECT_CONFLICT_GROUPS,
  csvDirectDelimiterField,
  csvDirectFilePathField,
  csvDirectSampleRowsField,
  csvDirectSchemaField,
  csvDirectTableNameField,
  OptionalAdminCsvSampleRows,
  preprocessAnalyzeCsvDirectInput,
  preprocessCreateCsvDirectInput,
} from "./csv-direct-preprocess.js";
import {
  CsvDelimiterDefaultCommaField,
  csvDelimiterField,
  csvFilePathField,
  CsvHeaderDefaultTrueField,
  CsvSampleRowsDefault100Field,
  csvSchemaField,
  csvTableNameField,
  OptionalCsvHeader,
  OptionalCsvSampleRows,
  preprocessAnalyzeCsvInput,
  preprocessCreateCsvInput,
} from "./csv-preprocess.js";

/**
 * MCP registration schema for `sqlite_create_csv_table`.
 * Top-level `.strict()` `ZodObject` with no `.default()` or `z.preprocess()` wrapper.
 */
export const CreateCsvTableSchema = z
  .object({
    tableName: OptionalAdminString.describe(
      "Name for the CSV virtual table (supports schema-qualified names like 'temp.my_csv')",
    ),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(
      "Target database schema (default: main). Supports attached databases and 'temp'.",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    filePath: OptionalAdminString.describe("Absolute path to the CSV file"),
    filepath: OptionalAdminString.describe("Alias for filePath"),
    path: OptionalAdminString.describe("Alias for filePath"),
    file: OptionalAdminString.describe("Alias for filePath"),
    header: OptionalAdminBoolean.describe(
      "First row contains column names (default: true)",
    ),
    hasHeader: OptionalAdminBoolean.describe("Alias for header"),
    delimiter: OptionalAdminString.describe(
      "Column delimiter character (default: comma)",
    ),
    sep: OptionalAdminString.describe("Alias for delimiter"),
    separator: OptionalAdminString.describe("Alias for delimiter"),
  })
  .strict();

export const CreateCsvTableDirectPostPreprocessSchema = z
  .object({
    tableName: csvDirectTableNameField.describe(
      "Name for the CSV virtual table (supports schema-qualified names like 'temp.my_csv')",
    ),
    table: csvDirectTableNameField.optional().describe("Alias for tableName"),
    tbl: csvDirectTableNameField.optional().describe("Alias for tableName"),
    name: csvDirectTableNameField.optional().describe("Alias for tableName"),
    vtable: csvDirectTableNameField.optional().describe("Alias for tableName"),
    virtualTable: csvDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: csvDirectTableNameField.optional().describe("Alias for tableName"),
    schema: csvDirectSchemaField
      .optional()
      .describe(
        "Target database schema (default: main). Supports attached databases and 'temp'.",
      ),
    database: csvDirectSchemaField.optional().describe("Alias for schema"),
    db: csvDirectSchemaField.optional().describe("Alias for schema"),
    alias: csvDirectSchemaField.optional().describe("Alias for schema"),
    filePath: csvDirectFilePathField.describe("Absolute path to the CSV file"),
    filepath: csvDirectFilePathField
      .optional()
      .describe("Alias for filePath"),
    path: csvDirectFilePathField.optional().describe("Alias for filePath"),
    file: csvDirectFilePathField.optional().describe("Alias for filePath"),
    header: z
      .boolean()
      .default(true)
      .describe("First row contains column names (default: true)"),
    hasHeader: z.boolean().optional().describe("Alias for header"),
    delimiter: csvDirectDelimiterField
      .default(",")
      .describe("Column delimiter character (default: comma)"),
    sep: csvDirectDelimiterField.optional().describe("Alias for delimiter"),
    separator: csvDirectDelimiterField
      .optional()
      .describe("Alias for delimiter"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      CREATE_CSV_DIRECT_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_create_csv_table`. */
export const CreateCsvTableValidationSchema = buildValidatedPreprocessSchema(
  preprocessCreateCsvDirectInput,
  INVALID_ADMIN_INPUT,
  CreateCsvTableDirectPostPreprocessSchema,
);

export const CreateCsvTablePostPreprocessSchema = z
  .object({
    tableName: csvTableNameField.describe(
      "Name for the CSV virtual table (supports schema-qualified names like 'temp.my_csv')",
    ),
    table: csvTableNameField.optional().describe("Alias for tableName"),
    table_name: csvTableNameField.optional().describe("Alias for tableName"),
    tbl: csvTableNameField.optional().describe("Alias for tableName"),
    name: csvTableNameField.optional().describe("Alias for tableName"),
    vtable: csvTableNameField.optional().describe("Alias for tableName"),
    virtualTable: csvTableNameField.optional().describe("Alias for tableName"),
    virtual_table: csvTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: csvTableNameField.optional().describe("Alias for tableName"),
    schema: csvSchemaField
      .optional()
      .describe(
        "Target database schema (default: main). Supports attached databases and 'temp'.",
      ),
    database: csvSchemaField.optional().describe("Alias for schema"),
    db: csvSchemaField.optional().describe("Alias for schema"),
    alias: csvSchemaField.optional().describe("Alias for schema"),
    filePath: csvFilePathField.describe("Absolute path to the CSV file"),
    file_path: csvFilePathField.optional().describe("Alias for filePath"),
    filepath: csvFilePathField.optional().describe("Alias for filePath"),
    path: csvFilePathField.optional().describe("Alias for filePath"),
    file: csvFilePathField.optional().describe("Alias for filePath"),
    header: CsvHeaderDefaultTrueField,
    hasHeader: OptionalCsvHeader.describe("Alias for header"),
    has_header: OptionalCsvHeader.describe("Alias for header"),
    delimiter: CsvDelimiterDefaultCommaField,
    sep: csvDelimiterField.describe("Alias for delimiter"),
    separator: csvDelimiterField.describe("Alias for delimiter"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, CREATE_CSV_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_create_csv_table`. */
export const CreateCsvTableCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateCsvInput,
    INVALID_ADMIN_INPUT,
    CreateCsvTablePostPreprocessSchema,
  );

/**
 * MCP registration schema for `sqlite_analyze_csv_schema`.
 * Top-level `.strict()` `ZodObject` with no `.default()` or `z.preprocess()` wrapper.
 */
export const AnalyzeCsvSchemaSchema = z
  .object({
    filePath: OptionalAdminString.describe("Absolute path to the CSV file"),
    filepath: OptionalAdminString.describe("Alias for filePath"),
    path: OptionalAdminString.describe("Alias for filePath"),
    file: OptionalAdminString.describe("Alias for filePath"),
    header: OptionalAdminBoolean.describe(
      "First row contains column names (default: true)",
    ),
    hasHeader: OptionalAdminBoolean.describe("Alias for header"),
    sampleRows: OptionalAdminCsvSampleRows.describe(
      "Number of rows to sample for type inference (default: 100)",
    ),
    sampleSize: OptionalAdminCsvSampleRows.describe("Alias for sampleRows"),
    limit: OptionalAdminCsvSampleRows.describe("Alias for sampleRows"),
    maxRows: OptionalAdminCsvSampleRows.describe("Alias for sampleRows"),
    delimiter: OptionalAdminString.describe(
      "Column delimiter character (default: comma)",
    ),
    sep: OptionalAdminString.describe("Alias for delimiter"),
    separator: OptionalAdminString.describe("Alias for delimiter"),
  })
  .strict();

export const AnalyzeCsvSchemaDirectPostPreprocessSchema = z
  .object({
    filePath: csvDirectFilePathField.describe("Absolute path to the CSV file"),
    filepath: csvDirectFilePathField
      .optional()
      .describe("Alias for filePath"),
    path: csvDirectFilePathField.optional().describe("Alias for filePath"),
    file: csvDirectFilePathField.optional().describe("Alias for filePath"),
    header: z
      .boolean()
      .default(true)
      .describe("First row contains column names (default: true)"),
    hasHeader: z.boolean().optional().describe("Alias for header"),
    sampleRows: csvDirectSampleRowsField
      .default(100)
      .describe("Number of rows to sample for type inference (default: 100)"),
    sampleSize: csvDirectSampleRowsField
      .optional()
      .describe("Alias for sampleRows"),
    limit: csvDirectSampleRowsField.optional().describe("Alias for sampleRows"),
    maxRows: csvDirectSampleRowsField
      .optional()
      .describe("Alias for sampleRows"),
    delimiter: csvDirectDelimiterField
      .default(",")
      .describe("Column delimiter character (default: comma)"),
    sep: csvDirectDelimiterField.optional().describe("Alias for delimiter"),
    separator: csvDirectDelimiterField
      .optional()
      .describe("Alias for delimiter"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      ANALYZE_CSV_DIRECT_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_analyze_csv_schema`. */
export const AnalyzeCsvSchemaValidationSchema = buildValidatedPreprocessSchema(
  preprocessAnalyzeCsvDirectInput,
  INVALID_ADMIN_INPUT,
  AnalyzeCsvSchemaDirectPostPreprocessSchema,
);

export const AnalyzeCsvSchemaPostPreprocessSchema = z
  .object({
    filePath: csvFilePathField.describe("Absolute path to the CSV file"),
    file_path: csvFilePathField.optional().describe("Alias for filePath"),
    filepath: csvFilePathField.optional().describe("Alias for filePath"),
    path: csvFilePathField.optional().describe("Alias for filePath"),
    file: csvFilePathField.optional().describe("Alias for filePath"),
    header: CsvHeaderDefaultTrueField,
    hasHeader: OptionalCsvHeader.describe("Alias for header"),
    has_header: OptionalCsvHeader.describe("Alias for header"),
    sampleRows: CsvSampleRowsDefault100Field,
    sample_rows: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    sampleSize: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    sample_size: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    limit: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    maxRows: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    max_rows: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    delimiter: CsvDelimiterDefaultCommaField,
    sep: csvDelimiterField.describe("Alias for delimiter"),
    separator: csvDelimiterField.describe("Alias for delimiter"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, ANALYZE_CSV_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_analyze_csv_schema`. */
export const AnalyzeCsvSchemaCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessAnalyzeCsvInput,
    INVALID_ADMIN_INPUT,
    AnalyzeCsvSchemaPostPreprocessSchema,
  );

export type CreateCsvTableInput = z.infer<
  typeof CreateCsvTableValidationSchema
>;
export type AnalyzeCsvSchemaInput = z.infer<
  typeof AnalyzeCsvSchemaValidationSchema
>;
