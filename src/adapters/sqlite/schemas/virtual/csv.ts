/**
 * CSV Virtual Table Input Schemas
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceBoolean,
  coerceNumber,
  stripNullOptionalFields,
} from "./outputs-and-helpers.js";
import {
  listVtableSchemaField,
  vtableNameField,
} from "./dbstat-and-vtable.js";

const csvFilePathField = z
  .string()
  .trim()
  .min(1, "File path cannot be empty");

const csvDelimiterBase = z
  .string()
  .length(1, "Delimiter must be exactly one character")
  .regex(
    /^[\t\x20\x21\x23-\x26\x28-\x7E]$/,
    "Delimiter must be a printable ASCII character or tab (excluding single and double quotes)",
  );

const coerceDelimiter = (val: unknown): unknown => {
  if (typeof val === "string") {
    const unwrapped =
      val.length >= 3 &&
      ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'")) ||
        (val.startsWith("`") && val.endsWith("`")))
        ? val.slice(1, -1)
        : val;
    if (unwrapped === "\\t") return "\t";
    return unwrapped;
  }
  return val;
};

export const CreateCsvTableSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        table_name: "tableName",
        table: "tableName",
        tbl: "tableName",
        name: "tableName",
        vtable: "tableName",
        virtualTable: "tableName",
        virtual_table: "tableName",
        target: "tableName",
        database: "schema",
        db: "schema",
        alias: "schema",
        file_path: "filePath",
        filepath: "filePath",
        path: "filePath",
        file: "filePath",
        has_header: "header",
        hasHeader: "header",
        sep: "delimiter",
        separator: "delimiter",
      }),
      [
        "table_name",
        "table",
        "tbl",
        "name",
        "vtable",
        "virtualTable",
        "virtual_table",
        "target",
        "schema",
        "database",
        "db",
        "alias",
        "file_path",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "has_header",
        "delimiter",
        "sep",
        "separator",
      ],
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the virtual table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

const csvSampleRowsBase = z
  .number()
  .int()
  .min(1, "sampleRows must be at least 1")
  .max(1000, "sampleRows cannot exceed 1000");

export const AnalyzeCsvSchemaSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        file_path: "filePath",
        filepath: "filePath",
        path: "filePath",
        file: "filePath",
        has_header: "header",
        hasHeader: "header",
        sample_rows: "sampleRows",
        sampleSize: "sampleRows",
        sample_size: "sampleRows",
        limit: "sampleRows",
        maxRows: "sampleRows",
        max_rows: "sampleRows",
        sep: "delimiter",
        separator: "delimiter",
      }),
      [
        "file_path",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "has_header",
        "sampleRows",
        "sample_rows",
        "sampleSize",
        "sample_size",
        "limit",
        "maxRows",
        "max_rows",
        "delimiter",
        "sep",
        "separator",
      ],
    ),
  z
    .object({
      filePath: csvFilePathField.describe("Path to the CSV file"),
      filepath: csvFilePathField.optional().describe("Alias for filePath"),
      path: csvFilePathField.optional().describe("Alias for filePath"),
      file: csvFilePathField.optional().describe("Alias for filePath"),
      header: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("First row is header"),
      ),
      hasHeader: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for header"),
      ),
      sampleRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase
          .optional()
          .default(100)
          .describe("Rows to sample (1-1000)"),
      ),
      sampleSize: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      limit: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      maxRows: z.preprocess(
        coerceNumber,
        csvSampleRowsBase.optional().describe("Alias for sampleRows"),
      ),
      delimiter: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().default(",").describe("Column delimiter"),
      ),
      sep: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
      separator: z.preprocess(
        coerceDelimiter,
        csvDelimiterBase.optional().describe("Alias for delimiter"),
      ),
    })
    .strict(),
);

export type CreateCsvTableInput = z.infer<typeof CreateCsvTableSchema>;
export type AnalyzeCsvSchemaInput = z.infer<typeof AnalyzeCsvSchemaSchema>;
