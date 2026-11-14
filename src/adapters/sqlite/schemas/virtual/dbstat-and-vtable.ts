/**
 * DBStat, VacuumInto, and Virtual Table Management Schemas
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import { OptionalOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
import {
  dbstatSchemaScalarField,
  dbstatTableScalarField,
  OptionalDbStatLimit,
  preprocessDbStatInput,
} from "./dbstat-preprocess.js";
import {
  coerceBoolean,
  stripBlankVtableOptionalAliases,
  stripNullOptionalFields,
  unwrapDropVtableInput,
  unwrapListVtableInput,
  unwrapSingleCollectionItem,
  unwrapVtableInfoInput,
  vtableTableAliasKeys,
} from "./outputs-and-helpers.js";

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

const listVtablePatternField = z.preprocess(
  unwrapSingleCollectionItem,
  z.string().max(1000, "Pattern is too long").optional(),
);

export const listVtableSchemaField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters")
    .optional(),
);

const listVtablePatternAliasKeys = [
  "filter", "like", "query", "search",
  "name", "tableName", "table_name", "table", "tbl",
  "vtable", "virtualTable", "virtual_table", "target",
  "where", "whereClause", "where_clause",
] as const;

const listVtableOptionalKeys = [
  "pattern", ...listVtablePatternAliasKeys,
  "schema", "database", "db", "alias",
] as const;

export const ListVirtualTablesSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapListVtableInput(rawVal);
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, listVtableOptionalKeys),
          listVtablePatternAliasKeys,
          "pattern",
        ),
        {
          filter: "pattern",
          like: "pattern",
          query: "pattern",
          search: "pattern",
          name: "pattern",
          tableName: "pattern",
          table_name: "pattern",
          table: "pattern",
          tbl: "pattern",
          vtable: "pattern",
          virtualTable: "pattern",
          virtual_table: "pattern",
          target: "pattern",
          where: "pattern",
          whereClause: "pattern",
          where_clause: "pattern",
          database: "schema",
          db: "schema",
          alias: "schema",
        },
      ),
      listVtableOptionalKeys,
    );
  },
  z
    .object({
      pattern: listVtablePatternField.describe(
        "Optional LIKE pattern to filter",
      ),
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
      schema: listVtableSchemaField.describe(
        "Optional database schema name to filter by (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
    })
    .strict(),
);

export const vtableNameField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
);

const vtableInfoOptionalKeys = [
  "tableName", ...vtableTableAliasKeys, "schema", "database", "db", "alias",
] as const;

export const VirtualTableInfoSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapVtableInfoInput(rawVal);
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, vtableInfoOptionalKeys),
        ),
        {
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
        },
      ),
      vtableInfoOptionalKeys,
    );
  },
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table"),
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
    })
    .strict(),
);

const dropVtableOptionalKeys = [
  ...vtableInfoOptionalKeys,
  "ifExists", "if_exists", "ignoreMissing", "ignore_missing",
] as const;

export const DropVirtualTableSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapDropVtableInput(rawVal);
    return stripNullOptionalFields(
      resolveAliasesMoved(
        stripBlankVtableOptionalAliases(
          stripNullOptionalFields(val, dropVtableOptionalKeys),
        ),
        {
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
          if_exists: "ifExists",
          ignoreMissing: "ifExists",
          ignore_missing: "ifExists",
        },
      ),
      dropVtableOptionalKeys,
    );
  },
  z
    .object({
      tableName: vtableNameField.describe("Name of the virtual table to drop"),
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
      ifExists: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("If true, do not error if the virtual table does not exist"),
      ),
      ignoreMissing: z.preprocess(
        coerceBoolean,
        z.boolean().optional().describe("Alias for ifExists"),
      ),
    })
    .strict(),
);

export type DbStatInput = z.infer<typeof DbStatValidationSchema>;
export type VacuumIntoInput = z.infer<typeof VacuumIntoSchema>;
export type ListVirtualTablesInput = z.infer<typeof ListVirtualTablesSchema>;
export type VirtualTableInfoInput = z.infer<typeof VirtualTableInfoSchema>;
export type DropVirtualTableInput = z.infer<typeof DropVirtualTableSchema>;
