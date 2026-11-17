/**
 * JSON Group Object Alias Definitions
 *
 * Canonical alias groups and option key sets for `sqlite_json_group_object`.
 */

import type { AliasGroup } from "./admin-collection-coercers.js";

export const JSON_GROUP_OBJECT_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const JSON_GROUP_OBJECT_SCHEMA_ALIASES = [
  "database",
  "db",
  "alias",
] as const;

export const JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES = [
  "key_column",
  "key",
  "keyCol",
  "key_col",
  "keyColumnName",
  "key_column_name",
] as const;

export const JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES = [
  "value_column",
  "value",
  "valColumn",
  "val_column",
  "valueCol",
  "value_col",
  "valueColumnName",
  "value_column_name",
] as const;

export const JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
] as const;

export const JSON_GROUP_OBJECT_GROUP_BY_ALIASES = [
  "group_by_column",
  "groupBy",
  "group_by",
  "groupColumn",
  "group_column",
  "group",
] as const;

export const JSON_GROUP_OBJECT_AGGREGATE_ALIASES = [
  "aggregate_function",
  "aggregate",
  "agg",
  "aggFunction",
  "agg_function",
] as const;

export const JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES = [
  "allow_expressions",
  "allowExpression",
  "allow_expression",
  "expressions",
  "rawExpression",
  "raw_expression",
] as const;

export const JSON_GROUP_OBJECT_CONDITIONS_ALIASES = [
  "condition",
  "filter",
] as const;

export const JSON_GROUP_OBJECT_WHERE_ALIASES = [
  "where",
  "where_clause",
] as const;

export const JSON_GROUP_OBJECT_LIMIT_ALIASES = [
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
] as const;

export const JSON_GROUP_OBJECT_OFFSET_ALIASES = [
  "skip",
  "pageOffset",
  "page_offset",
] as const;

export const JSON_GROUP_OBJECT_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSON_GROUP_OBJECT_TABLE_ALIASES },
  { canonical: "schema", aliases: JSON_GROUP_OBJECT_SCHEMA_ALIASES },
  { canonical: "keyColumn", aliases: JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES },
  { canonical: "valueColumn", aliases: JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES },
  { canonical: "groupByColumn", aliases: JSON_GROUP_OBJECT_GROUP_BY_ALIASES },
  { canonical: "aggregateFunction", aliases: JSON_GROUP_OBJECT_AGGREGATE_ALIASES },
  {
    canonical: "allowExpressions",
    aliases: JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  },
  { canonical: "conditions", aliases: JSON_GROUP_OBJECT_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSON_GROUP_OBJECT_WHERE_ALIASES },
  { canonical: "limit", aliases: JSON_GROUP_OBJECT_LIMIT_ALIASES },
  { canonical: "offset", aliases: JSON_GROUP_OBJECT_OFFSET_ALIASES },
];

export const GROUP_OBJECT_SINGLE_STRING_FIELDS = [
  "table",
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "aggregateFunction",
  "whereClause",
] as const;

export const GROUP_OBJECT_OPTIONAL_NULLABLE_FIELDS = [
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "conditions",
  "whereClause",
  "aggregateFunction",
  "allowExpressions",
  "limit",
  "offset",
] as const;

export const GROUP_OBJECT_CONDITION_KEYS = [
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
] as const;

export const GROUP_OBJECT_VALUE_OR_AGG_KEYS = new Set<string>([
  "valueColumn",
  ...JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  "aggregateFunction",
  ...JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  ...JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES,
]);

export const GROUP_OBJECT_ALL_OPTION_KEYS = new Set<string>([
  "table",
  ...JSON_GROUP_OBJECT_TABLE_ALIASES,
  "schema",
  ...JSON_GROUP_OBJECT_SCHEMA_ALIASES,
  "keyColumn",
  ...JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES,
  "valueColumn",
  ...JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  ...JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_OBJECT_GROUP_BY_ALIASES,
  "aggregateFunction",
  ...JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  "allowExpressions",
  ...JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  "limit",
  ...JSON_GROUP_OBJECT_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_OBJECT_OFFSET_ALIASES,
  "whereClause",
  ...JSON_GROUP_OBJECT_WHERE_ALIASES,
]);
