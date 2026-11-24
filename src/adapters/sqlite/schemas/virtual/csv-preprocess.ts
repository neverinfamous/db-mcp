/**
 * Dual-Schema Input Preprocessing & Normalization for CSV Virtual Table Tools
 *
 * Isolates non-plain-object guards, container/positional unwrapping,
 * null/blank field stripping, and alias resolution so exported MCP registration
 * schemas remain pure `.strict()` `ZodObject` definitions while handler
 * validation schemas preserve full flexibility and reject hostile payloads.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyAdminValue } from "../admin/admin-input-guards.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
import { INVALID_ADMIN_INPUT } from "../admin/backup-analyze-preprocess.js";
import { omitNullAndUndefinedKeys } from "../admin/integrity-optimize-preprocess.js";
import { deduplicateMatchingCsvCodeModeAliases } from "./csv-conflict-helpers.js";
import {
  CSV_ALL_DELIMITER_KEYS,
  CSV_ALL_PATH_KEYS,
  CSV_ALL_SCHEMA_KEYS,
  CSV_ALL_TABLE_KEYS,
  CSV_DELIMITER_ALIAS_KEYS,
  CSV_HEADER_ALIAS_KEYS,
  CSV_PATH_ALIAS_KEYS,
  CSV_SAMPLE_ROWS_ALIAS_KEYS,
  CSV_TABLE_ALIAS_KEYS,
  pruneBlankAliasesInPopulatedGroups,
  pruneBlankOptionalAliasesWhenCanonicalUnset,
} from "./csv-fields.js";
import {
  ANALYZE_CSV_OPTIONAL_KEYS,
  CREATE_CSV_OPTIONAL_KEYS,
  unwrapAnalyzeCsvContainer,
  unwrapCreateCsvContainer,
} from "./csv-unwrap-helpers.js";

export {
  coerceCsvSampleRows,
  CsvDelimiterDefaultCommaField,
  csvDelimiterField,
  csvFilePathField,
  CsvHeaderDefaultTrueField,
  CsvSampleRowsDefault100Field,
  csvSchemaField,
  csvTableNameField,
  OptionalCsvHeader,
  OptionalCsvSampleRows,
} from "./csv-fields.js";

const CREATE_CSV_ALIAS_MAP: Record<string, string> = {
  ...Object.fromEntries(CSV_TABLE_ALIAS_KEYS.map((k) => [k, "tableName"])),
  database: "schema",
  db: "schema",
  alias: "schema",
  ...Object.fromEntries(CSV_PATH_ALIAS_KEYS.map((k) => [k, "filePath"])),
  ...Object.fromEntries(CSV_HEADER_ALIAS_KEYS.map((k) => [k, "header"])),
  ...Object.fromEntries(CSV_DELIMITER_ALIAS_KEYS.map((k) => [k, "delimiter"])),
};

const ANALYZE_CSV_ALIAS_MAP: Record<string, string> = {
  ...Object.fromEntries(CSV_PATH_ALIAS_KEYS.map((k) => [k, "filePath"])),
  ...Object.fromEntries(CSV_HEADER_ALIAS_KEYS.map((k) => [k, "header"])),
  ...Object.fromEntries(
    CSV_SAMPLE_ROWS_ALIAS_KEYS.map((k) => [k, "sampleRows"]),
  ),
  ...Object.fromEntries(CSV_DELIMITER_ALIAS_KEYS.map((k) => [k, "delimiter"])),
};

/** Preprocess input for `sqlite_create_csv_table`: guard containers, prune blank aliases, resolve aliases. */
export const preprocessCreateCsvInput = (rawVal: unknown): unknown => {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return INVALID_ADMIN_INPUT;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapCreateCsvContainer(rawVal);
  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }
  const clean = omitNullAndUndefinedKeys(candidate, CREATE_CSV_OPTIONAL_KEYS);
  if (!isRecord(clean)) {
    return clean;
  }
  pruneBlankAliasesInPopulatedGroups(clean, [
    {
      keys: CSV_ALL_TABLE_KEYS,
      preserveTab: false,
      treatQuotedEmptyAsBlank: false,
    },
    {
      keys: CSV_ALL_SCHEMA_KEYS,
      preserveTab: false,
      treatQuotedEmptyAsBlank: false,
    },
    {
      keys: CSV_ALL_PATH_KEYS,
      preserveTab: false,
      treatQuotedEmptyAsBlank: false,
    },
    {
      keys: CSV_ALL_DELIMITER_KEYS,
      preserveTab: true,
      treatQuotedEmptyAsBlank: false,
    },
  ]);
  // [INVARIANT] Strip blank optional aliases (`database`/`db`/`alias`, `sep`/`separator`) when canonical key is unset.
  pruneBlankOptionalAliasesWhenCanonicalUnset(
    clean,
    "schema",
    ["database", "db", "alias"],
    { preserveTab: false, treatQuotedEmptyAsBlank: false },
  );
  pruneBlankOptionalAliasesWhenCanonicalUnset(
    clean,
    "delimiter",
    CSV_DELIMITER_ALIAS_KEYS,
    { preserveTab: true, treatQuotedEmptyAsBlank: false },
  );
  const resolved = moveCodeModeAliases(clean, CREATE_CSV_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCsvCodeModeAliases(resolved, true, false);
  }
  return resolved;
};

/** Preprocess input for `sqlite_analyze_csv_schema`: guard containers, prune blank aliases, resolve aliases. */
export const preprocessAnalyzeCsvInput = (rawVal: unknown): unknown => {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return INVALID_ADMIN_INPUT;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapAnalyzeCsvContainer(rawVal);
  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }
  const clean = omitNullAndUndefinedKeys(candidate, ANALYZE_CSV_OPTIONAL_KEYS);
  if (!isRecord(clean)) {
    return clean;
  }
  pruneBlankAliasesInPopulatedGroups(clean, [
    {
      keys: CSV_ALL_PATH_KEYS,
      preserveTab: false,
      treatQuotedEmptyAsBlank: false,
    },
    {
      keys: CSV_ALL_DELIMITER_KEYS,
      preserveTab: true,
      treatQuotedEmptyAsBlank: false,
    },
  ]);
  pruneBlankOptionalAliasesWhenCanonicalUnset(
    clean,
    "delimiter",
    CSV_DELIMITER_ALIAS_KEYS,
    { preserveTab: true, treatQuotedEmptyAsBlank: false },
  );
  const resolved = moveCodeModeAliases(clean, ANALYZE_CSV_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCsvCodeModeAliases(resolved, false, true);
  }
  return resolved;
};
