import { ADMIN_SCH_KEYS } from "../admin/backup-analyze-preprocess.js";

export const RTREE_TABLE_ALIAS_KEYS = [
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
  "table_name",
] as const;

export const RTREE_DIM_ALIAS_KEYS = ["dims", "dimension", "dim"] as const;

export const RTREE_ID_COL_ALIAS_KEYS = [
  "id_column",
  "idCol",
  "id_col",
  "id",
  "pk",
  "primaryKey",
  "primary_key",
  "column",
  "columnName",
  "column_name",
  "col",
  "colName",
  "col_name",
  "field",
] as const;

export const RTREE_ALIAS_MAP: Record<string, string> = {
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
  dims: "dimensions",
  dimension: "dimensions",
  dim: "dimensions",
  id_column: "idColumn",
  idCol: "idColumn",
  id_col: "idColumn",
  id: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  column: "idColumn",
  columnName: "idColumn",
  column_name: "idColumn",
  col: "idColumn",
  colName: "idColumn",
  col_name: "idColumn",
  field: "idColumn",
};

export const RTREE_OPTIONAL_KEYS = [
  ...ADMIN_SCH_KEYS,
  "dimensions",
  ...RTREE_DIM_ALIAS_KEYS,
  "idColumn",
  ...RTREE_ID_COL_ALIAS_KEYS,
] as const;

export const RTREE_SNAKE_ALIASES = [
  "table_name",
  "virtual_table",
  "id_column",
  "id_col",
  "primary_key",
  "column_name",
  "col_name",
] as const;

export const SERIES_STEP_ALIAS_KEYS = [
  "increment",
  "by",
  "stepSize",
  "step_size",
] as const;

export const SERIES_COL_ALIAS_KEYS = [
  "column_name",
  "column",
  "col",
  "colName",
  "col_name",
  "field",
  "idColumn",
  "id_column",
  "idCol",
  "id_col",
  "id",
  "pk",
  "primaryKey",
  "primary_key",
] as const;

export const SERIES_ALIAS_MAP: Record<string, string> = {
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
  from: "start",
  to: "stop",
  end: "stop",
  increment: "step",
  by: "step",
  stepSize: "step",
  step_size: "step",
  column_name: "columnName",
  column: "columnName",
  col: "columnName",
  colName: "columnName",
  col_name: "columnName",
  field: "columnName",
  idColumn: "columnName",
  id_column: "columnName",
  idCol: "columnName",
  id_col: "columnName",
  id: "columnName",
  pk: "columnName",
  primaryKey: "columnName",
  primary_key: "columnName",
};

export const SERIES_OPTIONAL_KEYS = [
  ...ADMIN_SCH_KEYS,
  "step",
  ...SERIES_STEP_ALIAS_KEYS,
  "columnName",
  ...SERIES_COL_ALIAS_KEYS,
] as const;

export const SERIES_SNAKE_ALIASES = [
  "table_name",
  "virtual_table",
  "step_size",
  "column_name",
  "col_name",
  "id_column",
  "id_col",
  "primary_key",
] as const;
