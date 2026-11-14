/**
 * DBStat, VacuumInto, and Virtual Table Management Schemas
 */

import { z } from "zod";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import { OptionalOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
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
    summarize: OptionalOptimizeBoolean.describe(
      "If true, return aggregated per-table stats instead of raw page-level data",
    ),
    summary: OptionalOptimizeBoolean.describe("Alias for summarize"),
    aggregate: OptionalOptimizeBoolean.describe("Alias for summarize"),
    group: OptionalOptimizeBoolean.describe("Alias for summarize"),
    limit: OptionalDbStatLimit.describe(
      "Maximum number of tables/pages to return (default: 100)",
    ),
    maxRows: OptionalDbStatLimit.describe("Alias for limit"),
    max: OptionalDbStatLimit.describe("Alias for limit"),
    maxResults: OptionalDbStatLimit.describe("Alias for limit"),
    excludeSystemTables: OptionalOptimizeBoolean.describe(
      "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
    ),
    excludeSystem: OptionalOptimizeBoolean.describe(
      "Alias for excludeSystemTables",
    ),
    includeSystemTables: OptionalOptimizeBoolean.describe(
      "Include SpatiaLite system tables and indexes in results (inverted alias for excludeSystemTables).",
    ),
    includeSystem: OptionalOptimizeBoolean.describe(
      "Inverted alias for excludeSystemTables",
    ),
  })
  .strict();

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

export const DbStatValidationSchema = z.preprocess(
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

export const ListVirtualTablesValidationSchema = z.preprocess(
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
