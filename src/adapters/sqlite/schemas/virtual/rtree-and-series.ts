/**
 * R-Tree & Series Table Input Schemas (Dual-Schema Architecture)
 *
 * Registration schemas (`CreateRtreeTableSchema`, `CreateSeriesTableSchema`)
 * are pure top-level `.strict()` `ZodObject`s so `McpServer` `tools/list` emits
 * full JSON Schema property types, bounds, and descriptions. Direct MCP handler
 * validation (`*ValidationSchema`) enforces literal plain objects and documented
 * aliases without Code Mode coercions, while Code Mode handler validation
 * (`*CodeModeValidationSchema`) preserves container/quote/snake_case/dotted-column
 * derivation heuristics.
 */

import { z } from "zod";
import { OptionalAdminString } from "../admin/backup-analyze-preprocess.js";
import {
  OptionalAdminRtreeDimensions,
  OptionalAdminSeriesInt,
  preprocessCreateRtreeDirectInput,
  preprocessCreateSeriesDirectInput,
  rtreeDirectDimensionsField,
  rtreeSeriesDirectColumnField,
  rtreeSeriesDirectSchemaField,
  rtreeSeriesDirectTableNameField,
  seriesDirectIntField,
  seriesDirectNonZeroStepField,
} from "./rtree-series-direct-preprocess.js";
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
    dimensions: OptionalAdminRtreeDimensions.describe(
      "Number of dimensions (1-5)",
    ),
    dims: OptionalAdminRtreeDimensions.describe("Alias for dimensions"),
    dimension: OptionalAdminRtreeDimensions.describe("Alias for dimensions"),
    dim: OptionalAdminRtreeDimensions.describe("Alias for dimensions"),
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

export const CreateRtreeTableDirectPostPreprocessSchema = z
  .object({
    tableName: rtreeSeriesDirectTableNameField.describe(
      "Name for the R-Tree table",
    ),
    table: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    tbl: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    name: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    vtable: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    virtualTable: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    schema: rtreeSeriesDirectSchemaField
      .optional()
      .describe(RTREE_SCHEMA_DESCRIPTION),
    database: rtreeSeriesDirectSchemaField
      .optional()
      .describe("Alias for schema"),
    db: rtreeSeriesDirectSchemaField.optional().describe("Alias for schema"),
    alias: rtreeSeriesDirectSchemaField.optional().describe("Alias for schema"),
    dimensions: rtreeDirectDimensionsField
      .default(2)
      .describe("Number of dimensions (1-5)"),
    dims: rtreeDirectDimensionsField
      .optional()
      .describe("Alias for dimensions"),
    dimension: rtreeDirectDimensionsField
      .optional()
      .describe("Alias for dimensions"),
    dim: rtreeDirectDimensionsField.optional().describe("Alias for dimensions"),
    idColumn: rtreeSeriesDirectColumnField
      .default("id")
      .describe("ID column name"),
    idCol: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
    id: rtreeSeriesDirectColumnField.optional().describe("Alias for idColumn"),
    pk: rtreeSeriesDirectColumnField.optional().describe("Alias for idColumn"),
    primaryKey: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
    column: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
    columnName: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
    col: rtreeSeriesDirectColumnField.optional().describe("Alias for idColumn"),
    colName: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
    field: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for idColumn"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_create_rtree_table`. */
export const CreateRtreeTableValidationSchema = z.preprocess(
  preprocessCreateRtreeDirectInput,
  CreateRtreeTableDirectPostPreprocessSchema,
);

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

/** Code Mode handler validation schema for `sqlite_create_rtree_table`. */
export const CreateRtreeTableCodeModeValidationSchema = z.preprocess(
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
    start: OptionalAdminSeriesInt.describe("Start value"),
    from: OptionalAdminSeriesInt.describe("Alias for start"),
    stop: OptionalAdminSeriesInt.describe("Stop value"),
    to: OptionalAdminSeriesInt.describe("Alias for stop"),
    end: OptionalAdminSeriesInt.describe("Alias for stop"),
    step: OptionalAdminSeriesInt.describe("Step value"),
    increment: OptionalAdminSeriesInt.describe("Alias for step"),
    by: OptionalAdminSeriesInt.describe("Alias for step"),
    stepSize: OptionalAdminSeriesInt.describe("Alias for step"),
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

export const CreateSeriesTableDirectPostPreprocessSchema = z
  .object({
    tableName: rtreeSeriesDirectTableNameField.describe(
      "Name for the series table",
    ),
    table: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    tbl: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    name: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    vtable: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    virtualTable: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    target: rtreeSeriesDirectTableNameField
      .optional()
      .describe("Alias for tableName"),
    schema: rtreeSeriesDirectSchemaField
      .optional()
      .describe(RTREE_SCHEMA_DESCRIPTION),
    database: rtreeSeriesDirectSchemaField
      .optional()
      .describe("Alias for schema"),
    db: rtreeSeriesDirectSchemaField.optional().describe("Alias for schema"),
    alias: rtreeSeriesDirectSchemaField.optional().describe("Alias for schema"),
    start: seriesDirectIntField.describe("Start value"),
    from: seriesDirectIntField.optional().describe("Alias for start"),
    stop: seriesDirectIntField.describe("Stop value"),
    to: seriesDirectIntField.optional().describe("Alias for stop"),
    end: seriesDirectIntField.optional().describe("Alias for stop"),
    step: seriesDirectNonZeroStepField.default(1).describe("Step value"),
    increment: seriesDirectNonZeroStepField
      .optional()
      .describe("Alias for step"),
    by: seriesDirectNonZeroStepField.optional().describe("Alias for step"),
    stepSize: seriesDirectNonZeroStepField
      .optional()
      .describe("Alias for step"),
    columnName: rtreeSeriesDirectColumnField
      .default("value")
      .describe("Column name"),
    column: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    col: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    colName: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    field: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    idColumn: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    idCol: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    id: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    pk: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
    primaryKey: rtreeSeriesDirectColumnField
      .optional()
      .describe("Alias for columnName"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_create_series_table`. */
export const CreateSeriesTableValidationSchema = z.preprocess(
  preprocessCreateSeriesDirectInput,
  CreateSeriesTableDirectPostPreprocessSchema,
);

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

/** Code Mode handler validation schema for `sqlite_create_series_table`. */
export const CreateSeriesTableCodeModeValidationSchema = z.preprocess(
  preprocessCreateSeriesInput,
  CreateSeriesTablePostPreprocessSchema,
);

export type CreateRtreeTableInput = z.infer<
  typeof CreateRtreeTableValidationSchema
>;
export type CreateSeriesTableInput = z.infer<
  typeof CreateSeriesTableValidationSchema
>;
