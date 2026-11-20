/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_json_normalize_column` and `sqlite_json_security_scan`.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `normalize-security-preprocess.ts`). Enforces literal Direct MCP input
 * hygiene (`allowSwappedMainTemp = false`), canonical key precedence
 * (preserving blank canonical overrides), leading `WHERE` SQL stripping,
 * and strict container/prototype/cycle checks.
 */

import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
} from "./jsonb-storage-aliases.js";
import { prepareDirectJsonFilterInput } from "./jsonb-storage-direct-preprocess.js";

/** Documented aliases mapped into canonical `outputFormat` for `sqlite_json_normalize_column`. */
export const JSON_NORMALIZE_FORMAT_ALIASES = [
  "output_format",
  "targetFormat",
  "target_format",
  "format",
  "mode",
] as const;

const SHARED_NULLABLE_KEYS = [
  "table",
  ...JSONB_TABLE_ALIASES,
  "schema",
  ...JSONB_SCHEMA_ALIASES,
  "column",
  ...JSONB_COLUMN_ALIASES,
  "conditions",
  ...JSONB_CONDITIONS_ALIASES,
  "whereClause",
  "where_clause",
  "where",
] as const;

const JSON_NORMALIZE_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "outputFormat",
  ...JSON_NORMALIZE_FORMAT_ALIASES,
  "expectedVersion",
  ...JSONB_CONVERT_VERSION_ALIASES,
]);

const JSON_SECURITY_SCAN_NULLABLE_KEYS = new Set<string>([
  ...SHARED_NULLABLE_KEYS,
  "sampleSize",
  ...JSON_STORAGE_SAMPLE_SIZE_ALIASES,
]);

const JSON_NORMALIZE_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "outputFormat",
  "conditions",
  "whereClause",
  "expectedVersion",
]);

const JSON_SECURITY_SCAN_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "sampleSize",
  "conditions",
  "whereClause",
]);

/** Direct MCP preprocessor for `sqlite_json_normalize_column`. */
export const preprocessJsonNormalizeColumnDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = prepareDirectJsonFilterInput(rawVal, {
    nullableKeys: JSON_NORMALIZE_NULLABLE_KEYS,
    canonicalKeys: JSON_NORMALIZE_CANONICAL_KEYS,
    scalarKeys: ["table", "schema", "column", "outputFormat", "whereClause"],
    numericKey: "expectedVersion",
    numericAliases: JSONB_CONVERT_VERSION_ALIASES,
    extraAliasGroups: [
      { canonical: "outputFormat", aliases: JSON_NORMALIZE_FORMAT_ALIASES },
    ],
  });
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (Object.prototype.hasOwnProperty.call(safe, "outputFormat")) {
    const fmtVal = safe["outputFormat"];
    if (
      typeof fmtVal === "object" ||
      typeof fmtVal === "boolean" ||
      typeof fmtVal === "bigint"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
  }
  return safe;
};

/** Direct MCP preprocessor for `sqlite_json_security_scan`. */
export const preprocessJsonSecurityScanDirectInput = (
  rawVal: unknown,
): unknown =>
  prepareDirectJsonFilterInput(rawVal, {
    nullableKeys: JSON_SECURITY_SCAN_NULLABLE_KEYS,
    canonicalKeys: JSON_SECURITY_SCAN_CANONICAL_KEYS,
    scalarKeys: ["table", "schema", "column", "whereClause"],
    numericKey: "sampleSize",
    numericAliases: JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  });
