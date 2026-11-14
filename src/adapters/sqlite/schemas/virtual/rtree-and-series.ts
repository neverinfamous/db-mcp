import { z } from "zod";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import {
  OptionalNonZeroStepField,
  OptionalRtreeDimensions,
  OptionalSeriesInt,
  preprocessCreateRtreeInput,
  preprocessCreateSeriesInput,
  RequiredSeriesInt,
  RtreeDimensionsField,
  rtreeSeriesColumnField,
  rtreeSeriesSchemaField,
  rtreeSeriesTableNameField,
  SeriesStepField,
} from "./rtree-series-preprocess.js";

const RTREE_SCHEMA_DESCRIPTION =
  "Database schema name (defaults to 'main'). Use 'temp' for temporary tables or an attached database alias.";

/**
 * Pure ZodObject registration schema for `sqlite_create_rtree_table` (`tools/list`).
 * Keep top-level `.strict()` without wrappers, required keys, or embedded defaults so
 * alias invocations, empty inputs, and `null` optional fields reach handler validation cleanly.
 */
export const CreateRtreeTableSchema = z
  .object({
    tableName: OptionalAdminString.describe("Name for the R-Tree table"),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(RTREE_SCHEMA_DESCRIPTION),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    dimensions: OptionalRtreeDimensions.describe("Number of dimensions (1-5)"),
    dims: OptionalRtreeDimensions.describe("Alias for dimensions"),
    dimension: OptionalRtreeDimensions.describe("Alias for dimensions"),
    dim: OptionalRtreeDimensions.describe("Alias for dimensions"),
    idColumn: OptionalAdminString.describe("ID column name"),
    idCol: OptionalAdminString.describe("Alias for idColumn"),
    id: OptionalAdminString.describe("Alias for idColumn"),
    pk: OptionalAdminString.describe("Alias for idColumn"),
    primaryKey: OptionalAdminString.describe("Alias for idColumn"),
    column: OptionalAdminString.describe("Alias for idColumn"),
    columnName: OptionalAdminString.describe("Alias for idColumn"),
    col: OptionalAdminString.describe("Alias for idColumn"),
    colName: OptionalAdminString.describe("Alias for idColumn"),
    field: OptionalAdminString.describe("Alias for idColumn"),
  })
  .strict();

export const CreateRtreeTablePostPreprocessSchema = z
  .object({
    tableName: rtreeSeriesTableNameField.describe("Name for the R-Tree table"),
    table: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    tbl: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    name: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    vtable: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    virtualTable: rtreeSeriesTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    schema: rtreeSeriesSchemaField.describe(RTREE_SCHEMA_DESCRIPTION),
    database: rtreeSeriesSchemaField.describe("Alias for schema"),
    db: rtreeSeriesSchemaField.describe("Alias for schema"),
    alias: rtreeSeriesSchemaField.describe("Alias for schema"),
    dimensions: RtreeDimensionsField.describe("Number of dimensions (1-5)"),
    dims: OptionalRtreeDimensions.describe("Alias for dimensions"),
    dimension: OptionalRtreeDimensions.describe("Alias for dimensions"),
    dim: OptionalRtreeDimensions.describe("Alias for dimensions"),
    idColumn: rtreeSeriesColumnField.default("id").describe("ID column name"),
    idCol: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    id: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    pk: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    primaryKey: rtreeSeriesColumnField
      .optional()
      .describe("Alias for idColumn"),
    column: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    columnName: rtreeSeriesColumnField
      .optional()
      .describe("Alias for idColumn"),
    col: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    colName: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
    field: rtreeSeriesColumnField.optional().describe("Alias for idColumn"),
  })
  .strict();

export const CreateRtreeTableValidationSchema = z.preprocess(
  preprocessCreateRtreeInput,
  CreateRtreeTablePostPreprocessSchema,
);

/**
 * Pure ZodObject registration schema for `sqlite_create_series_table` (`tools/list`).
 * Keep top-level `.strict()` without wrappers, required keys, or embedded defaults so
 * alias invocations, `step: 0` domain validation, empty inputs, and `null` optional fields
 * reach handler validation cleanly.
 */
export const CreateSeriesTableSchema = z
  .object({
    tableName: OptionalAdminString.describe("Name for the series table"),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(RTREE_SCHEMA_DESCRIPTION),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    start: OptionalSeriesInt.describe("Start value"),
    from: OptionalSeriesInt.describe("Alias for start"),
    stop: OptionalSeriesInt.describe("Stop value"),
    to: OptionalSeriesInt.describe("Alias for stop"),
    end: OptionalSeriesInt.describe("Alias for stop"),
    step: OptionalSeriesInt.describe("Step value"),
    increment: OptionalSeriesInt.describe("Alias for step"),
    by: OptionalSeriesInt.describe("Alias for step"),
    stepSize: OptionalSeriesInt.describe("Alias for step"),
    columnName: OptionalAdminString.describe("Column name"),
    column: OptionalAdminString.describe("Alias for columnName"),
    col: OptionalAdminString.describe("Alias for columnName"),
    colName: OptionalAdminString.describe("Alias for columnName"),
    field: OptionalAdminString.describe("Alias for columnName"),
    idColumn: OptionalAdminString.describe("Alias for columnName"),
    idCol: OptionalAdminString.describe("Alias for columnName"),
    id: OptionalAdminString.describe("Alias for columnName"),
    pk: OptionalAdminString.describe("Alias for columnName"),
    primaryKey: OptionalAdminString.describe("Alias for columnName"),
  })
  .strict();

export const CreateSeriesTablePostPreprocessSchema = z
  .object({
    tableName: rtreeSeriesTableNameField.describe("Name for the series table"),
    table: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    tbl: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    name: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    vtable: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    virtualTable: rtreeSeriesTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: rtreeSeriesTableNameField.optional().describe("Alias for tableName"),
    schema: rtreeSeriesSchemaField.describe(RTREE_SCHEMA_DESCRIPTION),
    database: rtreeSeriesSchemaField.describe("Alias for schema"),
    db: rtreeSeriesSchemaField.describe("Alias for schema"),
    alias: rtreeSeriesSchemaField.describe("Alias for schema"),
    start: RequiredSeriesInt.describe("Start value"),
    from: OptionalSeriesInt.describe("Alias for start"),
    stop: RequiredSeriesInt.describe("Stop value"),
    to: OptionalSeriesInt.describe("Alias for stop"),
    end: OptionalSeriesInt.describe("Alias for stop"),
    step: SeriesStepField.describe("Step value"),
    increment: OptionalNonZeroStepField.describe("Alias for step"),
    by: OptionalNonZeroStepField.describe("Alias for step"),
    stepSize: OptionalNonZeroStepField.describe("Alias for step"),
    columnName: rtreeSeriesColumnField.default("value").describe("Column name"),
    column: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    col: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    colName: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    field: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    idColumn: rtreeSeriesColumnField
      .optional()
      .describe("Alias for columnName"),
    idCol: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    id: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    pk: rtreeSeriesColumnField.optional().describe("Alias for columnName"),
    primaryKey: rtreeSeriesColumnField
      .optional()
      .describe("Alias for columnName"),
  })
  .strict();

export const CreateSeriesTableValidationSchema = z.preprocess(
  preprocessCreateSeriesInput,
  CreateSeriesTablePostPreprocessSchema,
);

export type CreateRtreeTableInput = z.infer<
  typeof CreateRtreeTableValidationSchema
>;
export type CreateSeriesTableInput = z.infer<
  typeof CreateSeriesTableValidationSchema
>;
