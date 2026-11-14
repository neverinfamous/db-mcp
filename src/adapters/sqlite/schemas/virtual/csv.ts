/**
 * CSV Virtual Table Input Schemas (Dual-Schema Architecture)
 *
 * Registration schemas (`CreateCsvTableSchema`, `AnalyzeCsvSchemaSchema`) are
 * pure top-level `.strict()` `ZodObject`s so `McpServer` `tools/list` emits full
 * JSON Schema property types, bounds, and descriptions. Handler validation
 * schemas (`*ValidationSchema`) apply `z.preprocess(...)` container/alias
 * normalization, hostile-object guards, and defaults.
 */

import { z } from "zod";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import { OptionalOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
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
    header: OptionalOptimizeBoolean.describe(
      "First row contains column names (default: true)",
    ),
    hasHeader: OptionalOptimizeBoolean.describe("Alias for header"),
    delimiter: OptionalAdminString.describe(
      "Column delimiter character (default: comma)",
    ),
    sep: OptionalAdminString.describe("Alias for delimiter"),
    separator: OptionalAdminString.describe("Alias for delimiter"),
  })
  .strict();

export const CreateCsvTablePostPreprocessSchema = z
  .object({
    tableName: csvTableNameField.describe(
      "Name for the CSV virtual table (supports schema-qualified names like 'temp.my_csv')",
    ),
    table: csvTableNameField.optional().describe("Alias for tableName"),
    tbl: csvTableNameField.optional().describe("Alias for tableName"),
    name: csvTableNameField.optional().describe("Alias for tableName"),
    vtable: csvTableNameField.optional().describe("Alias for tableName"),
    virtualTable: csvTableNameField.optional().describe("Alias for tableName"),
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
    filepath: csvFilePathField.optional().describe("Alias for filePath"),
    path: csvFilePathField.optional().describe("Alias for filePath"),
    file: csvFilePathField.optional().describe("Alias for filePath"),
    header: CsvHeaderDefaultTrueField,
    hasHeader: OptionalCsvHeader.describe("Alias for header"),
    delimiter: CsvDelimiterDefaultCommaField,
    sep: csvDelimiterField.describe("Alias for delimiter"),
    separator: csvDelimiterField.describe("Alias for delimiter"),
  })
  .strict();

export const CreateCsvTableValidationSchema = z.preprocess(
  preprocessCreateCsvInput,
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
    header: OptionalOptimizeBoolean.describe(
      "First row contains column names (default: true)",
    ),
    hasHeader: OptionalOptimizeBoolean.describe("Alias for header"),
    sampleRows: OptionalCsvSampleRows.describe(
      "Number of rows to sample for type inference (default: 100)",
    ),
    sampleSize: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    limit: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    maxRows: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    delimiter: OptionalAdminString.describe(
      "Column delimiter character (default: comma)",
    ),
    sep: OptionalAdminString.describe("Alias for delimiter"),
    separator: OptionalAdminString.describe("Alias for delimiter"),
  })
  .strict();

export const AnalyzeCsvSchemaPostPreprocessSchema = z
  .object({
    filePath: csvFilePathField.describe("Absolute path to the CSV file"),
    filepath: csvFilePathField.optional().describe("Alias for filePath"),
    path: csvFilePathField.optional().describe("Alias for filePath"),
    file: csvFilePathField.optional().describe("Alias for filePath"),
    header: CsvHeaderDefaultTrueField,
    hasHeader: OptionalCsvHeader.describe("Alias for header"),
    sampleRows: CsvSampleRowsDefault100Field,
    sampleSize: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    limit: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    maxRows: OptionalCsvSampleRows.describe("Alias for sampleRows"),
    delimiter: CsvDelimiterDefaultCommaField,
    sep: csvDelimiterField.describe("Alias for delimiter"),
    separator: csvDelimiterField.describe("Alias for delimiter"),
  })
  .strict();

export const AnalyzeCsvSchemaValidationSchema = z.preprocess(
  preprocessAnalyzeCsvInput,
  AnalyzeCsvSchemaPostPreprocessSchema,
);

export type CreateCsvTableInput = z.infer<
  typeof CreateCsvTableValidationSchema
>;
export type AnalyzeCsvSchemaInput = z.infer<
  typeof AnalyzeCsvSchemaValidationSchema
>;
