/**
 * Documented Alias Constants for `sqlite_jsonb_convert` and `sqlite_json_storage_info`.
 */

import { type AliasGroup } from "./admin-collection-coercers.js";
import {
  JSON_MERGE_COLUMN_ALIASES as JSONB_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES as JSONB_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES as JSONB_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES as JSONB_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES as JSONB_CONVERT_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES as JSONB_WHERE_ALIASES,
} from "./validate-merge-preprocess.js";

export {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
};

/** Documented aliases for `sampleSize` on `sqlite_json_storage_info`. */
export const JSON_STORAGE_SAMPLE_SIZE_ALIASES = [
  "sample",
  "sample_size",
  "limit",
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
  "topK",
  "top_k",
] as const;

/** Complete alias group list for `sqlite_jsonb_convert`. */
export const JSONB_CONVERT_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
  { canonical: "expectedVersion", aliases: JSONB_CONVERT_VERSION_ALIASES },
];

/** Complete alias group list for `sqlite_json_storage_info`. */
export const JSON_STORAGE_INFO_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "sampleSize", aliases: JSON_STORAGE_SAMPLE_SIZE_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
];
