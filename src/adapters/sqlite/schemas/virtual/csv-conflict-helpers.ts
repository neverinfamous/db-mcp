/**
 * Conflict-Group Definitions & Code Mode Alias Deduplication for CSV Tools
 *
 * Isolates conflict groups and coerced Code Mode alias deduplication so
 * `csv-fields.ts`, `csv-preprocess.ts`, and `csv.ts` remain compact and
 * cycle-free under `isolate: false`.
 */

import { unwrapAdminPathQuotes } from "../admin/backup-analyze-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "../admin/pragma-preprocess.js";
import {
  coerceCsvSampleRows,
  CSV_DELIMITER_ALIAS_KEYS,
  CSV_HEADER_ALIAS_KEYS,
  CSV_PATH_ALIAS_KEYS,
  CSV_SAMPLE_ROWS_ALIAS_KEYS,
  CSV_TABLE_ALIAS_KEYS,
  normalizeDelimiterValue,
  preprocessCsvHeader,
} from "./csv-fields.js";

export const CREATE_CSV_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "tableName",
    aliasKeys: CSV_TABLE_ALIAS_KEYS,
    label: "tableName",
  },
  {
    canonicalKey: "schema",
    aliasKeys: ["database", "db", "alias"],
    label: "schema",
  },
  {
    canonicalKey: "filePath",
    aliasKeys: CSV_PATH_ALIAS_KEYS,
    label: "filePath",
  },
  {
    canonicalKey: "header",
    aliasKeys: CSV_HEADER_ALIAS_KEYS,
    label: "header",
  },
  {
    canonicalKey: "delimiter",
    aliasKeys: CSV_DELIMITER_ALIAS_KEYS,
    label: "delimiter",
  },
];

export const ANALYZE_CSV_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "filePath",
      aliasKeys: CSV_PATH_ALIAS_KEYS,
      label: "filePath",
    },
    {
      canonicalKey: "header",
      aliasKeys: CSV_HEADER_ALIAS_KEYS,
      label: "header",
    },
    {
      canonicalKey: "sampleRows",
      aliasKeys: CSV_SAMPLE_ROWS_ALIAS_KEYS,
      label: "sampleRows",
    },
    {
      canonicalKey: "delimiter",
      aliasKeys: CSV_DELIMITER_ALIAS_KEYS,
      label: "delimiter",
    },
  ];

function deduplicateTransformedAliases(
  record: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
  normalizeFn: (val: unknown) => unknown,
  guardFn: (val: unknown) => boolean,
): void {
  const canon = normalizeFn(record[canonicalKey]);
  if (!guardFn(canon)) {
    return;
  }
  for (const key of aliasKeys) {
    if (!(key in record)) {
      continue;
    }
    const aliasVal = normalizeFn(record[key]);
    if (guardFn(aliasVal) && Object.is(aliasVal, canon)) {
      Reflect.deleteProperty(record, key);
    }
  }
}

const isValidCsvPathString = (val: unknown): boolean =>
  typeof val === "string" && val.trim() !== "";

export const normalizeCsvPathForComparison = (val: unknown): unknown => {
  const unwrapped = unwrapAdminPathQuotes(val);
  return typeof unwrapped === "string" ? unwrapped.trim() : unwrapped;
};

const isBooleanValue = (val: unknown): boolean => typeof val === "boolean";

const isValidCsvDelimiterChar = (val: unknown): boolean =>
  typeof val === "string" &&
  val.length === 1 &&
  val !== '"' &&
  (val === "\t" || val.trim().length > 0);

const isValidSampleRowsInt = (val: unknown): boolean =>
  typeof val === "number" && Number.isInteger(val) && val >= 1 && val <= 1000;

/**
 * Remove redundant Code Mode CSV aliases whose coerced values match the
 * canonical field so conflicting aliases fail deterministically while
 * equivalent forms (`["/a.csv"]` vs `"/a.csv"`, `"yes"` vs `1n`, etc.) pass.
 */
export const deduplicateMatchingCsvCodeModeAliases = (
  record: Record<string, unknown>,
  includeTableAndSchema: boolean,
  includeSampleRows: boolean,
): void => {
  if (includeTableAndSchema) {
    deduplicateMatchingCodeModeStringAliases(
      record,
      "tableName",
      CSV_TABLE_ALIAS_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(record, "schema", [
      "database",
      "db",
      "alias",
    ]);
  }
  deduplicateTransformedAliases(
    record,
    "filePath",
    CSV_PATH_ALIAS_KEYS,
    normalizeCsvPathForComparison,
    isValidCsvPathString,
  );
  deduplicateTransformedAliases(
    record,
    "header",
    CSV_HEADER_ALIAS_KEYS,
    preprocessCsvHeader,
    isBooleanValue,
  );
  deduplicateTransformedAliases(
    record,
    "delimiter",
    CSV_DELIMITER_ALIAS_KEYS,
    normalizeDelimiterValue,
    isValidCsvDelimiterChar,
  );
  if (includeSampleRows) {
    deduplicateTransformedAliases(
      record,
      "sampleRows",
      CSV_SAMPLE_ROWS_ALIAS_KEYS,
      coerceCsvSampleRows,
      isValidSampleRowsInt,
    );
  }
};
