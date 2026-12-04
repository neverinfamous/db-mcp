/**
 * Direct MCP Input Preprocessing & Field Schemas for CSV Virtual Table Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, tab-escape string coercion,
 * numeric/boolean string/BigInt coercions, blank canonical overrides, or
 * undocumented `snake_case` keys, while preserving documented optional
 * `null` -> `undefined` semantics and documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessDirectPlainAliasRecord } from "../admin/backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "../admin/pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "../admin/pragma-preprocess.js";
import { listVtableDirectSchemaField } from "./vtable-list-direct-preprocess.js";

const CREATE_CSV_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  table: "tableName",
  tbl: "tableName",
  name: "tableName",
  vtable: "tableName",
  virtualTable: "tableName",
  target: "tableName",
};

const CREATE_CSV_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const CSV_DIRECT_PATH_ALIAS_MAP: Record<string, string> = {
  filepath: "filePath",
  path: "filePath",
  file: "filePath",
};

const CSV_DIRECT_HEADER_ALIAS_MAP: Record<string, string> = {
  hasHeader: "header",
};

const CSV_DIRECT_DELIM_ALIAS_MAP: Record<string, string> = {
  sep: "delimiter",
  separator: "delimiter",
};

const ANALYZE_CSV_DIRECT_SAMPLE_ALIAS_MAP: Record<string, string> = {
  sampleSize: "sampleRows",
  limit: "sampleRows",
  maxRows: "sampleRows",
};

const CREATE_CSV_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...CREATE_CSV_DIRECT_TBL_ALIAS_MAP,
  ...CREATE_CSV_DIRECT_SCH_ALIAS_MAP,
  ...CSV_DIRECT_PATH_ALIAS_MAP,
  ...CSV_DIRECT_HEADER_ALIAS_MAP,
  ...CSV_DIRECT_DELIM_ALIAS_MAP,
};

const ANALYZE_CSV_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...CSV_DIRECT_PATH_ALIAS_MAP,
  ...CSV_DIRECT_HEADER_ALIAS_MAP,
  ...ANALYZE_CSV_DIRECT_SAMPLE_ALIAS_MAP,
  ...CSV_DIRECT_DELIM_ALIAS_MAP,
};

const CREATE_CSV_DIRECT_TBL_ALIASES = Object.keys(
  CREATE_CSV_DIRECT_TBL_ALIAS_MAP,
);
const CREATE_CSV_DIRECT_SCH_ALIASES = Object.keys(
  CREATE_CSV_DIRECT_SCH_ALIAS_MAP,
);
const CSV_DIRECT_PATH_ALIASES = Object.keys(CSV_DIRECT_PATH_ALIAS_MAP);
const CSV_DIRECT_DELIM_ALIASES = Object.keys(CSV_DIRECT_DELIM_ALIAS_MAP);

const CREATE_CSV_DIRECT_KEYS = [
  "tableName",
  ...CREATE_CSV_DIRECT_TBL_ALIASES,
  "schema",
  ...CREATE_CSV_DIRECT_SCH_ALIASES,
  "filePath",
  ...CSV_DIRECT_PATH_ALIASES,
  "header",
  "hasHeader",
  "delimiter",
  ...CSV_DIRECT_DELIM_ALIASES,
] as const;

const ANALYZE_CSV_DIRECT_SAMPLE_ALIASES = Object.keys(
  ANALYZE_CSV_DIRECT_SAMPLE_ALIAS_MAP,
);

const ANALYZE_CSV_DIRECT_KEYS = [
  "filePath",
  ...CSV_DIRECT_PATH_ALIASES,
  "header",
  "hasHeader",
  "sampleRows",
  ...ANALYZE_CSV_DIRECT_SAMPLE_ALIASES,
  "delimiter",
  ...CSV_DIRECT_DELIM_ALIASES,
] as const;

export const CREATE_CSV_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: CREATE_CSV_DIRECT_TBL_ALIASES,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: CREATE_CSV_DIRECT_SCH_ALIASES,
      label: "schema",
    },
    {
      canonicalKey: "filePath",
      aliasKeys: CSV_DIRECT_PATH_ALIASES,
      label: "filePath",
    },
    {
      canonicalKey: "header",
      aliasKeys: ["hasHeader"],
      label: "header",
    },
    {
      canonicalKey: "delimiter",
      aliasKeys: CSV_DIRECT_DELIM_ALIASES,
      label: "delimiter",
    },
  ];

export const ANALYZE_CSV_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "filePath",
      aliasKeys: CSV_DIRECT_PATH_ALIASES,
      label: "filePath",
    },
    {
      canonicalKey: "header",
      aliasKeys: ["hasHeader"],
      label: "header",
    },
    {
      canonicalKey: "sampleRows",
      aliasKeys: ANALYZE_CSV_DIRECT_SAMPLE_ALIASES,
      label: "sampleRows",
    },
    {
      canonicalKey: "delimiter",
      aliasKeys: CSV_DIRECT_DELIM_ALIASES,
      label: "delimiter",
    },
  ];

/** Registration field helper preserving `integer` JSON Schema bounds while accepting JSON `null`. */
export const OptionalAdminCsvSampleRows = z.preprocess(
  nullToUndefined,
  z
    .number()
    .int("sampleRows must be an integer")
    .min(1, "sampleRows must be at least 1")
    .max(1000, "sampleRows cannot exceed 1000")
    .optional(),
);

/** Direct MCP table name field for `sqlite_create_csv_table` (literal string, no container unwrapping). */
export const csvDirectTableNameField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

/** Direct MCP file path field for CSV tools (literal string, no quote or container unwrapping). */
export const csvDirectFilePathField = z
  .string()
  .trim()
  .min(1, "File path cannot be empty")
  .max(1024, "File path exceeds maximum allowed length of 1024 characters");

/** Direct MCP schema field for `sqlite_create_csv_table` (literal string, no container unwrapping). */
export const csvDirectSchemaField = listVtableDirectSchemaField;

/** Direct MCP `sampleRows` field for `sqlite_analyze_csv_schema` (literal integer 1..1000). */
export const csvDirectSampleRowsField = z
  .number()
  .int("sampleRows must be an integer")
  .min(1, "sampleRows must be at least 1")
  .max(1000, "sampleRows cannot exceed 1000");

/** Direct MCP delimiter field (literal single character, preserving tab without quote/escape coercion). */
export const csvDirectDelimiterField = z
  .string()
  .min(1, "Delimiter cannot be empty")
  .max(1, "Delimiter must be a single character")
  .refine((d) => d !== '"', "Delimiter cannot be a double-quote character")
  .refine(
    (d) => d === "\t" || d.trim().length > 0,
    "Delimiter cannot be whitespace-only (except tab)",
  );

function stripBlankDelimiterAliasesWhenPopulated(
  obj: Record<string, unknown>,
): void {
  const canon = obj["delimiter"];
  if (typeof canon !== "string" || (canon !== "\t" && canon.trim() === "")) {
    return;
  }
  for (const k of CSV_DIRECT_DELIM_ALIASES) {
    const val = obj[k];
    if (typeof val === "string" && val !== "\t" && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
}

function preprocessCsvDirectPlainRecord(
  rawVal: unknown,
  documentedKeys: readonly string[],
  aliasMap: Record<string, string>,
  stringGroups: readonly { canonicalKey: string; aliasKeys: readonly string[] }[],
): unknown {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    documentedKeys,
    aliasMap,
    stringGroups,
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  for (const { canonicalKey, aliasKeys } of stringGroups) {
    deduplicateMatchingDirectStringAliases(resolved, canonicalKey, aliasKeys);
  }
  stripBlankDelimiterAliasesWhenPopulated(resolved);
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_create_csv_table`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys,
 * and resolves documented registration aliases literally.
 */
export function preprocessCreateCsvDirectInput(rawVal: unknown): unknown {
  return preprocessCsvDirectPlainRecord(
    rawVal,
    CREATE_CSV_DIRECT_KEYS,
    CREATE_CSV_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "tableName", aliasKeys: CREATE_CSV_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: CREATE_CSV_DIRECT_SCH_ALIASES },
      { canonicalKey: "filePath", aliasKeys: CSV_DIRECT_PATH_ALIASES },
    ],
  );
}

/**
 * Direct MCP preprocessor for `sqlite_analyze_csv_schema`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__` and undocumented `snake_case` keys,
 * and resolves documented registration aliases literally.
 */
export function preprocessAnalyzeCsvDirectInput(rawVal: unknown): unknown {
  return preprocessCsvDirectPlainRecord(
    rawVal,
    ANALYZE_CSV_DIRECT_KEYS,
    ANALYZE_CSV_DIRECT_ALIAS_MAP,
    [{ canonicalKey: "filePath", aliasKeys: CSV_DIRECT_PATH_ALIASES }],
  );
}
