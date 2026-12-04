/**
 * Shared Zod Field Builders for Core Upsert & BatchInsert Schemas.
 */

import type { z } from "zod";

export interface TableSchemaFields<
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
  TSch extends z.ZodType,
> {
  table: TReq;
  tableName: TOpt;
  table_name: TOpt;
  name: TOpt;
  tbl: TOpt;
  schema: TSch;
  database: TSch;
  db: TSch;
  alias: TSch;
}

/** Build canonical + alias table and schema fields preserving exact Zod field types. */
export const makeTableSchemaFields = <
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
  TSch extends z.ZodType,
>(
  reqTable: TReq,
  optTable: TOpt,
  schemaField: TSch,
): TableSchemaFields<TReq, TOpt, TSch> => ({
  table: reqTable.describe("Table name"),
  tableName: optTable.describe("Alias for table"),
  table_name: optTable.describe("Alias for table"),
  name: optTable.describe("Alias for table"),
  tbl: optTable.describe("Alias for table"),
  schema: schemaField.describe(
    "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: schemaField.describe("Alias for schema"),
  db: schemaField.describe("Alias for schema"),
  alias: schemaField.describe("Alias for schema"),
});

export interface UpsertOptionFields<
  TCol extends z.ZodType,
  TRet extends z.ZodType,
  TVer extends z.ZodType,
> {
  conflictColumns: TCol;
  conflict_columns: TCol;
  conflictColumn: TCol;
  conflict_column: TCol;
  onConflict: TCol;
  on_conflict: TCol;
  updateColumns: TCol;
  update_columns: TCol;
  updateColumn: TCol;
  update_column: TCol;
  returning: TRet;
  expectedVersion: TVer;
  expected_version: TVer;
  version: TVer;
}

/** Build `sqlite_upsert` option and alias fields preserving exact Zod field types. */
export const makeUpsertOptionFields = <
  TCol extends z.ZodType,
  TRet extends z.ZodType,
  TVer extends z.ZodType,
>(
  colList: TCol,
  returning: TRet,
  expectedVersion: TVer,
): UpsertOptionFields<TCol, TRet, TVer> => ({
  conflictColumns: colList.describe(
    "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
  ),
  conflict_columns: colList.describe("Alias for conflictColumns"),
  conflictColumn: colList.describe("Alias for conflictColumns"),
  conflict_column: colList.describe("Alias for conflictColumns"),
  onConflict: colList.describe("Alias for conflictColumns"),
  on_conflict: colList.describe("Alias for conflictColumns"),
  updateColumns: colList.describe(
    "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
  ),
  update_columns: colList.describe("Alias for updateColumns"),
  updateColumn: colList.describe("Alias for updateColumns"),
  update_column: colList.describe("Alias for updateColumns"),
  returning: returning.describe("Columns to return, or true for all columns"),
  expectedVersion: expectedVersion.describe(
    "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
  ),
  expected_version: expectedVersion.describe("Alias for expectedVersion"),
  version: expectedVersion.describe("Alias for expectedVersion"),
});

export interface BatchOptionFields<
  TOnC extends z.ZodType,
  TRet extends z.ZodType,
> {
  onConflict: TOnC;
  on_conflict: TOnC;
  conflictAction: TOnC;
  conflict_action: TOnC;
  returning: TRet;
}

/** Build `sqlite_batch_insert` option and alias fields preserving exact Zod field types. */
export const makeBatchOptionFields = <
  TOnC extends z.ZodType,
  TRet extends z.ZodType,
>(
  onConflict: TOnC,
  returning: TRet,
): BatchOptionFields<TOnC, TRet> => ({
  onConflict: onConflict.describe(
    "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
  ),
  on_conflict: onConflict.describe("Alias for onConflict"),
  conflictAction: onConflict.describe("Alias for onConflict"),
  conflict_action: onConflict.describe("Alias for onConflict"),
  returning: returning.describe("Columns to return, or true for all columns"),
});

export interface UpsertDataFields<
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
> {
  data: TReq;
  values: TOpt;
  row: TOpt;
  record: TOpt;
  item: TOpt;
}

/** Build `sqlite_upsert` data and alias fields preserving exact Zod field types. */
export const makeUpsertDataFields = <
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
>(
  reqData: TReq,
  optData: TOpt,
): UpsertDataFields<TReq, TOpt> => ({
  data: reqData.describe("Column-value pairs to insert"),
  values: optData.describe("Alias for data"),
  row: optData.describe("Alias for data"),
  record: optData.describe("Alias for data"),
  item: optData.describe("Alias for data"),
});

export interface BatchRowsFields<
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
> {
  rows: TReq;
  data: TOpt;
  values: TOpt;
  items: TOpt;
  records: TOpt;
}

/** Build `sqlite_batch_insert` rows and alias fields preserving exact Zod field types. */
export const makeBatchRowsFields = <
  TReq extends z.ZodType,
  TOpt extends z.ZodType,
>(
  reqRows: TReq,
  optRows: TOpt,
): BatchRowsFields<TReq, TOpt> => ({
  rows: reqRows.describe("Array of row objects to insert"),
  data: optRows.describe("Alias for rows"),
  values: optRows.describe("Alias for rows"),
  items: optRows.describe("Alias for rows"),
  records: optRows.describe("Alias for rows"),
});
