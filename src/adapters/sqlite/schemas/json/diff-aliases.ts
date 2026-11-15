/**
 * JSON Diff Alias Groups & Scalar Coercers
 *
 * Centralizes documented parameter alias mappings and strict registration/validation
 * scalar coercers for `sqlite_json_diff`.
 */

import type { AliasGroup } from "./admin-collection-coercers.js";

export const JSON_DIFF_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const JSON_DIFF_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

export const JSON_DIFF_COLUMN_ALIASES = [
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

export const JSON_DIFF_PATH1_ALIASES = [
  "firstPath",
  "first_path",
  "leftPath",
  "left_path",
  "sourcePath",
  "source_path",
  "fromPath",
  "from_path",
  "pathA",
  "path_a",
  "p1",
] as const;

export const JSON_DIFF_PATH2_ALIASES = [
  "secondPath",
  "second_path",
  "rightPath",
  "right_path",
  "targetPath",
  "target_path",
  "toPath",
  "to_path",
  "pathB",
  "path_b",
  "p2",
] as const;

export const JSON_DIFF_PATHS_ALIASES = [
  "path",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "comparePaths",
  "compare_paths",
] as const;

export const JSON_DIFF_CONDITIONS_ALIASES = ["condition", "filter"] as const;

export const JSON_DIFF_WHERE_ALIASES = ["where", "where_clause"] as const;

export const JSON_DIFF_LIMIT_ALIASES = [
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
  "topK",
  "top_k",
] as const;

export const JSON_DIFF_OFFSET_ALIASES = [
  "skip",
  "pageOffset",
  "page_offset",
] as const;

export const JSON_DIFF_ONLY_DIFF_ALIASES = [
  "only_differences",
  "diffOnly",
  "diff_only",
  "differencesOnly",
  "differences_only",
] as const;

export const JSON_DIFF_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSON_DIFF_TABLE_ALIASES },
  { canonical: "schema", aliases: JSON_DIFF_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSON_DIFF_COLUMN_ALIASES },
  { canonical: "path1", aliases: JSON_DIFF_PATH1_ALIASES },
  { canonical: "path2", aliases: JSON_DIFF_PATH2_ALIASES },
  { canonical: "paths", aliases: JSON_DIFF_PATHS_ALIASES },
  { canonical: "conditions", aliases: JSON_DIFF_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSON_DIFF_WHERE_ALIASES },
  { canonical: "limit", aliases: JSON_DIFF_LIMIT_ALIASES },
  { canonical: "offset", aliases: JSON_DIFF_OFFSET_ALIASES },
  { canonical: "onlyDifferences", aliases: JSON_DIFF_ONLY_DIFF_ALIASES },
];

function stripMatchingOuterQuotes(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (
      first === last &&
      (first === '"' || first === "'" || first === "`")
    ) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/**
 * Strictly coerce integer parameters (`limit`, `offset`) while preserving invalid
 * floats/blank strings/hex/unbounded BigInts for handler `VALIDATION_ERROR`.
 */
export function coerceDiffInteger(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      const num = Number(val);
      return Object.is(num, -0) ? 0 : num;
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const unquoted = stripMatchingOuterQuotes(val);
    if (!/^-?\d+$/.test(unquoted)) {
      return val;
    }
    const big = BigInt(unquoted);
    if (
      big < BigInt(Number.MIN_SAFE_INTEGER) ||
      big > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return val;
    }
    const num = Number(big);
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
}

/**
 * Registration-layer integer coercer: coerces `null`/`undefined` to `undefined`
 * and integer strings/BigInts to numbers while keeping out-of-range numbers
 * intact so handler validation emits structured `VALIDATION_ERROR`.
 */
export function coerceDiffOptionalRegNumber(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceDiffInteger(val);
}

/**
 * Strictly coerce boolean values (`true`/`false`, `1`/`0`, `1n`/`0n`, `"true"`,
 * `"false"`, `"1"`, `"0"`, `"yes"`, `"no"`, `"on"`, `"off"`), leaving blank or
 * invalid values intact so Zod reports structured `VALIDATION_ERROR`.
 */
export function coerceDiffBoolean(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return val;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
    return val;
  }
  if (typeof val === "string") {
    const lower = stripMatchingOuterQuotes(val).toLowerCase();
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    ) {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
  }
  return val;
}

/**
 * Registration-layer boolean coercer: coerces `null`/`undefined` to `undefined`
 * and documented boolean literals to booleans.
 */
export function coerceDiffOptionalRegBoolean(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceDiffBoolean(val);
}
