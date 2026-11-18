/**
 * DBStat, VacuumInto, and Virtual Table Management Schemas
 */

import { z } from "zod";
import { analyzeDirectTableField } from "../admin/backup-analyze-direct-preprocess.js";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import { OptionalAdminBoolean } from "../admin/integrity-optimize-direct-preprocess.js";
import { OptionalOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
import {
  dbstatDirectLimitField,
  dbstatDirectSchemaField,
  OptionalAdminDbStatLimit,
  preprocessDbStatDirectInput,
} from "./dbstat-direct-preprocess.js";
import {
  dbstatSchemaScalarField,
  dbstatTableScalarField,
  OptionalDbStatLimit,
  preprocessDbStatInput,
} from "./dbstat-preprocess.js";
import { unwrapSingleCollectionItem } from "./outputs-and-helpers.js";
import {
  DropIfExistsField,
  DropIgnoreMissingField,
  preprocessDropVirtualTableInput,
  preprocessVirtualTableInfoInput,
  vtableInfoDropTableField,
} from "./vtable-info-drop-preprocess.js";
import {
  listVtablePatternField,
  listVtableValidatedSchemaField,
  preprocessListVirtualTablesInput,
} from "./vtable-list-preprocess.js";
import {
  listVtableDirectPatternField,
  listVtableDirectSchemaField,
  preprocessListVirtualTablesDirectInput,
} from "./vtable-list-direct-preprocess.js";

export const DbStatSchema = z
  .object({
    table: OptionalAdminString.describe("Optional table name to filter"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    summarize: OptionalAdminBoolean.describe(
      "If true, return aggregated per-table stats instead of raw page-level data",
    ),
    summary: OptionalAdminBoolean.describe("Alias for summarize"),
    aggregate: OptionalAdminBoolean.describe("Alias for summarize"),
    group: OptionalAdminBoolean.describe("Alias for summarize"),
    limit: OptionalAdminDbStatLimit.describe(
      "Maximum number of tables/pages to return (default: 100)",
    ),
    maxRows: OptionalAdminDbStatLimit.describe("Alias for limit"),
    max: OptionalAdminDbStatLimit.describe("Alias for limit"),
    maxResults: OptionalAdminDbStatLimit.describe("Alias for limit"),
    excludeSystemTables: OptionalAdminBoolean.describe(
      "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
    ),
    excludeSystem: OptionalAdminBoolean.describe(
      "Alias for excludeSystemTables",
    ),
    includeSystemTables: OptionalAdminBoolean.describe(
      "Include SpatiaLite system tables and indexes in results (inverted alias for excludeSystemTables).",
    ),
    includeSystem: OptionalAdminBoolean.describe(
      "Inverted alias for excludeSystemTables",
    ),
  })
  .strict();

export const DbStatDirectPostPreprocessSchema = z
  .object({
    table: analyzeDirectTableField
      .optional()
      .describe("Optional table name to filter"),
    tableName: analyzeDirectTableField
      .optional()
      .describe("Alias for table"),
    tbl: analyzeDirectTableField.optional().describe("Alias for table"),
    target: analyzeDirectTableField.optional().describe("Alias for table"),
    name: analyzeDirectTableField.optional().describe("Alias for table"),
    schema: dbstatDirectSchemaField
      .optional()
      .describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: dbstatDirectSchemaField.optional().describe("Alias for schema"),
    db: dbstatDirectSchemaField.optional().describe("Alias for schema"),
    alias: dbstatDirectSchemaField.optional().describe("Alias for schema"),
    summarize: z
      .boolean()
      .default(true)
      .describe(
        "If true, return aggregated per-table stats instead of raw page-level data",
      ),
    summary: z.boolean().optional().describe("Alias for summarize"),
    aggregate: z.boolean().optional().describe("Alias for summarize"),
    group: z.boolean().optional().describe("Alias for summarize"),
    limit: dbstatDirectLimitField
      .default(100)
      .describe("Maximum number of tables/pages to return (default: 100)"),
    maxRows: dbstatDirectLimitField.optional().describe("Alias for limit"),
    max: dbstatDirectLimitField.optional().describe("Alias for limit"),
    maxResults: dbstatDirectLimitField.optional().describe("Alias for limit"),
    excludeSystemTables: z
      .boolean()
      .default(true)
      .describe(
        "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
      ),
    excludeSystem: z
      .boolean()
      .optional()
      .describe("Alias for excludeSystemTables"),
    includeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Include SpatiaLite system tables and indexes in results (inverted alias for excludeSystemTables).",
      ),
    includeSystem: z
      .boolean()
      .optional()
      .describe("Inverted alias for excludeSystemTables"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_dbstat`. */
export const DbStatValidationSchema = z.preprocess(
  preprocessDbStatDirectInput,
  DbStatDirectPostPreprocessSchema,
);

export const DbStatPostPreprocessSchema = z
  .object({
    table: dbstatTableScalarField.describe("Optional table name to filter"),
    tableName: dbstatTableScalarField.describe("Alias for table"),
    tbl: dbstatTableScalarField.describe("Alias for table"),
    target: dbstatTableScalarField.describe("Alias for table"),
    name: dbstatTableScalarField.describe("Alias for table"),
    schema: dbstatSchemaScalarField.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: dbstatSchemaScalarField.describe("Alias for schema"),
    db: dbstatSchemaScalarField.describe("Alias for schema"),
    alias: dbstatSchemaScalarField.describe("Alias for schema"),
    summarize: OptionalOptimizeBoolean.default(true).describe(
      "If true, return aggregated per-table stats instead of raw page-level data",
    ),
    summary: OptionalOptimizeBoolean.describe("Alias for summarize"),
    aggregate: OptionalOptimizeBoolean.describe("Alias for summarize"),
    group: OptionalOptimizeBoolean.describe("Alias for summarize"),
    limit: OptionalDbStatLimit.default(100).describe(
      "Maximum number of tables/pages to return (default: 100)",
    ),
    maxRows: OptionalDbStatLimit.describe("Alias for limit"),
    max: OptionalDbStatLimit.describe("Alias for limit"),
    maxResults: OptionalDbStatLimit.describe("Alias for limit"),
    excludeSystemTables: OptionalOptimizeBoolean.default(true).describe(
      "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
    ),
    excludeSystem: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemTables",
    ),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_dbstat`. */
export const DbStatCodeModeValidationSchema = z.preprocess(
  preprocessDbStatInput,
  DbStatPostPreprocessSchema,
);

export const VacuumIntoSchema = z.object({
  into: z.string().optional().describe("Optional file path to vacuum into"),
}).strict();

export const listVtableSchemaField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters")
    .optional(),
);

export const ListVirtualTablesSchema = z
  .object({
    pattern: OptionalAdminString.describe("Optional LIKE pattern to filter"),
    filter: OptionalAdminString.describe("Alias for pattern"),
    like: OptionalAdminString.describe("Alias for pattern"),
    query: OptionalAdminString.describe("Alias for pattern"),
    search: OptionalAdminString.describe("Alias for pattern"),
    name: OptionalAdminString.describe("Alias for pattern"),
    tableName: OptionalAdminString.describe("Alias for pattern"),
    table: OptionalAdminString.describe("Alias for pattern"),
    tbl: OptionalAdminString.describe("Alias for pattern"),
    vtable: OptionalAdminString.describe("Alias for pattern"),
    virtualTable: OptionalAdminString.describe("Alias for pattern"),
    target: OptionalAdminString.describe("Alias for pattern"),
    where: OptionalAdminString.describe("Alias for pattern"),
    whereClause: OptionalAdminString.describe("Alias for pattern"),
    schema: OptionalAdminString.describe(
      "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const ListVirtualTablesDirectPostPreprocessSchema = z
  .object({
    pattern: listVtableDirectPatternField
      .optional()
      .describe("Optional LIKE pattern to filter"),
    filter: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    like: listVtableDirectPatternField.optional().describe("Alias for pattern"),
    query: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    search: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    name: listVtableDirectPatternField.optional().describe("Alias for pattern"),
    tableName: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    table: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    tbl: listVtableDirectPatternField.optional().describe("Alias for pattern"),
    vtable: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    virtualTable: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    target: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    where: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    whereClause: listVtableDirectPatternField
      .optional()
      .describe("Alias for pattern"),
    schema: listVtableDirectSchemaField
      .optional()
      .describe(
        "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: listVtableDirectSchemaField
      .optional()
      .describe("Alias for schema"),
    db: listVtableDirectSchemaField.optional().describe("Alias for schema"),
    alias: listVtableDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_list_virtual_tables`. */
export const ListVirtualTablesValidationSchema = z.preprocess(
  preprocessListVirtualTablesDirectInput,
  ListVirtualTablesDirectPostPreprocessSchema,
);

export const ListVirtualTablesPostPreprocessSchema = z
  .object({
    pattern: listVtablePatternField.describe("Optional LIKE pattern to filter"),
    filter: listVtablePatternField.describe("Alias for pattern"),
    like: listVtablePatternField.describe("Alias for pattern"),
    query: listVtablePatternField.describe("Alias for pattern"),
    search: listVtablePatternField.describe("Alias for pattern"),
    name: listVtablePatternField.describe("Alias for pattern"),
    tableName: listVtablePatternField.describe("Alias for pattern"),
    table: listVtablePatternField.describe("Alias for pattern"),
    tbl: listVtablePatternField.describe("Alias for pattern"),
    vtable: listVtablePatternField.describe("Alias for pattern"),
    virtualTable: listVtablePatternField.describe("Alias for pattern"),
    target: listVtablePatternField.describe("Alias for pattern"),
    where: listVtablePatternField.describe("Alias for pattern"),
    whereClause: listVtablePatternField.describe("Alias for pattern"),
    schema: listVtableValidatedSchemaField.describe(
      "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: listVtableValidatedSchemaField.describe("Alias for schema"),
    db: listVtableValidatedSchemaField.describe("Alias for schema"),
    alias: listVtableValidatedSchemaField.describe("Alias for schema"),
  })
  .strict();

/** Code Mode handler validation schema for `sqlite_list_virtual_tables`. */
export const ListVirtualTablesCodeModeValidationSchema = z.preprocess(
  preprocessListVirtualTablesInput,
  ListVirtualTablesPostPreprocessSchema,
);

export const vtableNameField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
);

export const VirtualTableInfoSchema = z
  .object({
    tableName: OptionalAdminString.describe("Name of the virtual table"),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const VirtualTableInfoPostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropTableField.describe("Name of the virtual table"),
    table: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    tbl: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    name: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    vtable: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    virtualTable: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    schema: listVtableValidatedSchemaField.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: listVtableValidatedSchemaField.describe("Alias for schema"),
    db: listVtableValidatedSchemaField.describe("Alias for schema"),
    alias: listVtableValidatedSchemaField.describe("Alias for schema"),
  })
  .strict();

export const VirtualTableInfoValidationSchema = z.preprocess(
  preprocessVirtualTableInfoInput,
  VirtualTableInfoPostPreprocessSchema,
);

export const DropVirtualTableSchema = z
  .object({
    tableName: OptionalAdminString.describe("Name of the virtual table to drop"),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    ifExists: OptionalOptimizeBoolean.describe(
      "If true, do not error if the virtual table does not exist",
    ),
    ignoreMissing: OptionalOptimizeBoolean.describe("Alias for ifExists"),
  })
  .strict();

export const DropVirtualTablePostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropTableField.describe(
      "Name of the virtual table to drop",
    ),
    table: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    tbl: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    name: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    vtable: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    virtualTable: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    schema: listVtableValidatedSchemaField.describe(
      "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: listVtableValidatedSchemaField.describe("Alias for schema"),
    db: listVtableValidatedSchemaField.describe("Alias for schema"),
    alias: listVtableValidatedSchemaField.describe("Alias for schema"),
    ifExists: DropIfExistsField.describe(
      "If true, do not error if the virtual table does not exist",
    ),
    ignoreMissing: DropIgnoreMissingField.describe("Alias for ifExists"),
  })
  .strict();

export const DropVirtualTableValidationSchema = z.preprocess(
  preprocessDropVirtualTableInput,
  DropVirtualTablePostPreprocessSchema,
);

export type DbStatInput = z.infer<typeof DbStatValidationSchema>;
export type VacuumIntoInput = z.infer<typeof VacuumIntoSchema>;
export type ListVirtualTablesInput = z.infer<
  typeof ListVirtualTablesValidationSchema
>;
export type VirtualTableInfoInput = z.infer<
  typeof VirtualTableInfoValidationSchema
>;
export type DropVirtualTableInput = z.infer<
  typeof DropVirtualTableValidationSchema
>;
