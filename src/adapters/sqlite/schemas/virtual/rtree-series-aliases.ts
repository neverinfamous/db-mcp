import { ADMIN_SCH_KEYS } from "../admin/backup-analyze-preprocess.js";
import type { PragmaAliasConflictGroup } from "../admin/pragma-preprocess.js";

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

export const RTREE_ALL_TABLE_KEYS = [
  "tableName",
  ...RTREE_TABLE_ALIAS_KEYS,
] as const;

export const RTREE_DIM_ALIAS_KEYS = ["dims", "dimension", "dim"] as const;

export const RTREE_ALL_DIM_KEYS = [
  "dimensions",
  ...RTREE_DIM_ALIAS_KEYS,
] as const;

export const RTREE_SERIES_ALL_SCHEMA_KEYS = [
  "schema",
  ...ADMIN_SCH_KEYS.slice(1),
] as const;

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

export const RTREE_ALL_ID_COL_KEYS = [
  "idColumn",
  ...RTREE_ID_COL_ALIAS_KEYS,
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
  ...RTREE_ALL_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
  "dimensions",
  ...RTREE_DIM_ALIAS_KEYS,
  "idColumn",
  ...RTREE_ID_COL_ALIAS_KEYS,
] as const;

export const SERIES_START_ALIAS_KEYS = ["from"] as const;
export const SERIES_ALL_START_KEYS = ["start", ...SERIES_START_ALIAS_KEYS] as const;
export const SERIES_STOP_ALIAS_KEYS = ["to", "end"] as const;
export const SERIES_ALL_STOP_KEYS = ["stop", ...SERIES_STOP_ALIAS_KEYS] as const;

export const SERIES_STEP_ALIAS_KEYS = [
  "increment",
  "by",
  "stepSize",
  "step_size",
] as const;

export const SERIES_ALL_STEP_KEYS = [
  "step",
  ...SERIES_STEP_ALIAS_KEYS,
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

export const SERIES_ALL_COL_KEYS = [
  "columnName",
  ...SERIES_COL_ALIAS_KEYS,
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
  ...RTREE_ALL_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
  ...SERIES_ALL_START_KEYS,
  ...SERIES_ALL_STOP_KEYS,
  "step",
  ...SERIES_STEP_ALIAS_KEYS,
  "columnName",
  ...SERIES_COL_ALIAS_KEYS,
] as const;

const DIRECT_SCH_ALIASES = ["database", "db", "alias"] as const;

const DIRECT_TBL_ALIASES = [
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "target",
] as const;

const DIRECT_RTREE_ID_COL_ALIASES = [
  "idCol",
  "id",
  "pk",
  "primaryKey",
  "column",
  "columnName",
  "col",
  "colName",
  "field",
] as const;

const DIRECT_SERIES_STEP_ALIASES = ["increment", "by", "stepSize"] as const;

const DIRECT_SERIES_COL_ALIASES = [
  "column",
  "col",
  "colName",
  "field",
  "idColumn",
  "idCol",
  "id",
  "pk",
  "primaryKey",
] as const;

/** Conflict-detection groups for Direct MCP `sqlite_create_rtree_table` aliases. */
export const RTREE_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: DIRECT_TBL_ALIASES,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: DIRECT_SCH_ALIASES,
      label: "schema",
    },
    {
      canonicalKey: "dimensions",
      aliasKeys: RTREE_DIM_ALIAS_KEYS,
      label: "dimensions",
    },
    {
      canonicalKey: "idColumn",
      aliasKeys: DIRECT_RTREE_ID_COL_ALIASES,
      label: "idColumn",
    },
  ];

/** Conflict-detection groups for Code Mode `sqlite_create_rtree_table` aliases. */
export const RTREE_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "tableName",
    aliasKeys: RTREE_TABLE_ALIAS_KEYS,
    label: "tableName",
  },
  {
    canonicalKey: "schema",
    aliasKeys: DIRECT_SCH_ALIASES,
    label: "schema",
  },
  {
    canonicalKey: "dimensions",
    aliasKeys: RTREE_DIM_ALIAS_KEYS,
    label: "dimensions",
  },
  {
    canonicalKey: "idColumn",
    aliasKeys: RTREE_ID_COL_ALIAS_KEYS,
    label: "idColumn",
  },
];

/** Conflict-detection groups for Direct MCP `sqlite_create_series_table` aliases. */
export const SERIES_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: DIRECT_TBL_ALIASES,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: DIRECT_SCH_ALIASES,
      label: "schema",
    },
    {
      canonicalKey: "start",
      aliasKeys: ["from"],
      label: "start",
    },
    {
      canonicalKey: "stop",
      aliasKeys: ["to", "end"],
      label: "stop",
    },
    {
      canonicalKey: "step",
      aliasKeys: DIRECT_SERIES_STEP_ALIASES,
      label: "step",
    },
    {
      canonicalKey: "columnName",
      aliasKeys: DIRECT_SERIES_COL_ALIASES,
      label: "columnName",
    },
  ];

/** Conflict-detection groups for Code Mode `sqlite_create_series_table` aliases. */
export const SERIES_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "tableName",
    aliasKeys: RTREE_TABLE_ALIAS_KEYS,
    label: "tableName",
  },
  {
    canonicalKey: "schema",
    aliasKeys: DIRECT_SCH_ALIASES,
    label: "schema",
  },
  {
    canonicalKey: "start",
    aliasKeys: ["from"],
    label: "start",
  },
  {
    canonicalKey: "stop",
    aliasKeys: ["to", "end"],
    label: "stop",
  },
  {
    canonicalKey: "step",
    aliasKeys: SERIES_STEP_ALIAS_KEYS,
    label: "step",
  },
  {
    canonicalKey: "columnName",
    aliasKeys: SERIES_COL_ALIAS_KEYS,
    label: "columnName",
  },
];
