/**
 * Alias Definitions for `sqlite_json_analyze_schema` and
 * `sqlite_create_json_collection`.
 *
 * Cycle-free constant definitions shared by Direct MCP and Code Mode schema
 * preprocessors and MCP SDK registration schemas.
 */

export const ANALYZE_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const ANALYZE_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

export const ANALYZE_COLUMN_ALIASES = [
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

export const ANALYZE_SAMPLE_SIZE_ALIASES = [
  "sample_size",
  "limit",
  "sample",
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
  "topK",
  "top_k",
] as const;

export const ANALYZE_SCHEMA_ALIAS_GROUPS = [
  {
    canonical: "table",
    aliases: ANALYZE_TABLE_ALIASES,
  },
  {
    canonical: "schema",
    aliases: ANALYZE_SCHEMA_ALIASES,
  },
  {
    canonical: "column",
    aliases: ANALYZE_COLUMN_ALIASES,
  },
  {
    canonical: "sampleSize",
    aliases: ANALYZE_SAMPLE_SIZE_ALIASES,
  },
] as const;

export const COLLECTION_TABLE_ALIASES = [
  "table",
  "table_name",
  "tbl",
  "name",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const COLLECTION_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

export const COLLECTION_ID_COL_ALIASES = [
  "id",
  "idCol",
  "id_col",
  "id_column",
  "pk",
  "primaryKey",
  "primary_key",
] as const;

export const COLLECTION_DATA_COL_ALIASES = [
  "data",
  "dataCol",
  "data_col",
  "data_column",
  "column",
  "columnName",
  "column_name",
  "jsonColumn",
  "json_column",
  "col",
] as const;

export const COLLECTION_TIMESTAMPS_ALIASES = [
  "timestamp",
  "withTimestamps",
  "with_timestamps",
  "includeTimestamps",
  "include_timestamps",
] as const;

export const COLLECTION_INDEXES_ALIASES = [
  "index",
  "paths",
  "indexPaths",
  "index_paths",
  "indexedPaths",
  "indexed_paths",
  "path",
  "jsonPath",
  "json_path",
] as const;

export const CREATE_COLLECTION_ALIAS_GROUPS = [
  {
    canonical: "tableName",
    aliases: COLLECTION_TABLE_ALIASES,
  },
  {
    canonical: "schema",
    aliases: COLLECTION_SCHEMA_ALIASES,
  },
  {
    canonical: "idColumn",
    aliases: COLLECTION_ID_COL_ALIASES,
  },
  {
    canonical: "dataColumn",
    aliases: COLLECTION_DATA_COL_ALIASES,
  },
  {
    canonical: "timestamps",
    aliases: COLLECTION_TIMESTAMPS_ALIASES,
  },
  {
    canonical: "indexes",
    aliases: COLLECTION_INDEXES_ALIASES,
  },
] as const;
