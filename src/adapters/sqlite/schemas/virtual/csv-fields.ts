/**
 * Shared CSV Virtual Table Schema Field Validators & Alias Definitions
 *
 * Isolates field-level Zod coercion, delimiter/tab preservation, and shared
 * alias/blank-group pruning helpers for `csv-preprocess.ts` and `csv.ts`.
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { hasForbiddenAdminOwnKeys } from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminPathQuotes,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "../admin/backup-analyze-preprocess.js";
import { coerceOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
import { listVtableValidatedSchemaField } from "./vtable-list-preprocess.js";

export const CSV_TABLE_ALIAS_KEYS = [
  "table_name",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
] as const;
export const CSV_ALL_TABLE_KEYS = ["tableName", ...CSV_TABLE_ALIAS_KEYS] as const;

export const CSV_PATH_ALIAS_KEYS = [
  "file_path",
  "filepath",
  "path",
  "file",
] as const;
export const CSV_ALL_PATH_KEYS = ["filePath", ...CSV_PATH_ALIAS_KEYS] as const;

export const CSV_HEADER_ALIAS_KEYS = ["hasHeader", "has_header"] as const;
export const CSV_ALL_HEADER_KEYS = ["header", ...CSV_HEADER_ALIAS_KEYS] as const;

export const CSV_DELIMITER_ALIAS_KEYS = ["sep", "separator"] as const;
export const CSV_ALL_DELIMITER_KEYS = [
  "delimiter",
  ...CSV_DELIMITER_ALIAS_KEYS,
] as const;

export const CSV_SAMPLE_ROWS_ALIAS_KEYS = [
  "sample_rows",
  "sampleSize",
  "sample_size",
  "limit",
  "maxRows",
  "max_rows",
] as const;
export const CSV_ALL_SAMPLE_ROWS_KEYS = [
  "sampleRows",
  ...CSV_SAMPLE_ROWS_ALIAS_KEYS,
] as const;

export const CSV_ALL_SCHEMA_KEYS = ["schema", ...ADMIN_SCH_KEYS] as const;

const CSV_DELIMITER_KEYS_SET = new Set<string>(CSV_ALL_DELIMITER_KEYS);

const hasUnsafeCsvScalarContainer = (rawVal: unknown): boolean =>
  typeof rawVal === "object" &&
  rawVal !== null &&
  (hasForbiddenAdminOwnKeys(rawVal) ||
    (isUnknownArray(rawVal) && rawVal.length === 1 && !(0 in rawVal)));

/** Coerce `sampleRows` values while preserving blank strings and invalid types so schema bounds reject cleanly. */
export const coerceCsvSampleRows = (rawVal: unknown): unknown => {
  if (hasUnsafeCsvScalarContainer(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapScalarFieldOrRejectObject(rawVal, true);
  if (
    unwrapped === undefined ||
    unwrapped === null ||
    typeof unwrapped === "symbol" ||
    typeof unwrapped === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof unwrapped === "boolean") {
    return unwrapped;
  }
  if (typeof unwrapped === "bigint") {
    return Number(unwrapped);
  }
  if (typeof unwrapped === "number") {
    return Object.is(unwrapped, -0) ? 0 : unwrapped;
  }
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (trimmed === "") {
      return "";
    }
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isNaN(parsed)) {
        return trimmed;
      }
      return Object.is(parsed, -0) ? 0 : parsed;
    }
    return trimmed;
  }
  return unwrapped;
};

const csvSampleRowsBase = z
  .number()
  .int("sampleRows must be an integer")
  .min(1, "sampleRows must be at least 1")
  .max(1000, "sampleRows cannot exceed 1000");

/** Optional integer field for `sqlite_analyze_csv_schema` MCP registration and handler validation. */
export const OptionalCsvSampleRows = buildValidatedPreprocessSchema(
  coerceCsvSampleRows,
  INVALID_ADMIN_INPUT,
  csvSampleRowsBase,
  "Invalid sampleRows: expected an integer between 1 and 1000",
).optional();

export const csvTableNameField = buildValidatedPreprocessSchema(
  (val) => {
    if (hasUnsafeCsvScalarContainer(val)) {
      return INVALID_ADMIN_INPUT;
    }
    const unwrapped = unwrapScalarFieldOrRejectObject(val, false);
    return unwrapped ?? INVALID_ADMIN_INPUT;
  },
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

export const csvFilePathField = buildValidatedPreprocessSchema(
  (val) => {
    if (hasUnsafeCsvScalarContainer(val)) {
      return INVALID_ADMIN_INPUT;
    }
    const unwrapped = unwrapScalarFieldOrRejectObject(val, true);
    return unwrapped ?? INVALID_ADMIN_INPUT;
  },
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "File path cannot be empty")
    .max(1024, "File path exceeds maximum allowed length of 1024 characters"),
  "Invalid file path: expected a non-empty string",
);

export const csvSchemaField = listVtableValidatedSchemaField;

export const normalizeDelimiterValue = (rawVal: unknown): unknown => {
  let val: unknown = rawVal;
  if (typeof val === "object" && val !== null) {
    if (
      (isUnknownArray(val) || isSetValue(val)) &&
      !hasExtraContainerProperties(val, isUnknownArray(val)) &&
      !hasForbiddenAdminOwnKeys(val)
    ) {
      if (isUnknownArray(val) && val.length === 1 && !(0 in val)) {
        return INVALID_ADMIN_INPUT;
      }
      const items = isUnknownArray(val) ? val : Array.from(val);
      if (
        items.length !== 1 ||
        (typeof items[0] === "object" && items[0] !== null)
      ) {
        return INVALID_ADMIN_INPUT;
      }
      val = items[0];
    } else {
      return INVALID_ADMIN_INPUT;
    }
  }
  if (val === undefined || val === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val !== "string") {
    return INVALID_ADMIN_INPUT;
  }
  if (val === "\t" || val === "\\t") {
    return "\t";
  }
  const trimmed = val.trim();
  if (trimmed === "") {
    return val;
  }
  if (
    trimmed === '"\t"' ||
    trimmed === "'\t'" ||
    trimmed === "`\t`" ||
    trimmed === '"\\t"' ||
    trimmed === "'\\t'" ||
    trimmed === "`\\t`"
  ) {
    return "\t";
  }
  const unquoted = String(unwrapAdminPathQuotes(trimmed));
  if (unquoted === "\\t" || unquoted === "\t") {
    return "\t";
  }
  return unquoted;
};

const csvDelimiterBase = z
  .string()
  .min(1, "Delimiter cannot be empty")
  .max(1, "Delimiter must be a single character")
  .refine((d) => d !== '"', "Delimiter cannot be a double-quote character")
  .refine(
    (d) => d === "\t" || d.trim().length > 0,
    "Delimiter cannot be whitespace-only (except tab)",
  );

export const csvDelimiterField = buildValidatedPreprocessSchema(
  normalizeDelimiterValue,
  INVALID_ADMIN_INPUT,
  csvDelimiterBase,
  "Invalid delimiter: expected a single non-quote character",
).optional();

export const preprocessCsvHeader = (rawVal: unknown): unknown => {
  if (hasUnsafeCsvScalarContainer(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapScalarFieldOrRejectObject(rawVal, false);
  if (
    unwrapped === undefined ||
    unwrapped === null ||
    typeof unwrapped === "symbol" ||
    typeof unwrapped === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const coerced = coerceOptimizeBoolean(unwrapped);
  if (typeof coerced === "object" && coerced !== null) {
    return INVALID_ADMIN_INPUT;
  }
  return coerced;
};

export const OptionalCsvHeader = buildValidatedPreprocessSchema(
  preprocessCsvHeader,
  INVALID_ADMIN_INPUT,
  z.boolean(),
  "Invalid header: expected a boolean",
).optional();

export const CsvHeaderDefaultTrueField = buildValidatedPreprocessSchema(
  preprocessCsvHeader,
  INVALID_ADMIN_INPUT,
  z.boolean(),
  "Invalid header: expected a boolean",
)
  .optional()
  .default(true)
  .describe("First row contains column names (default: true)");

export const CsvDelimiterDefaultCommaField = buildValidatedPreprocessSchema(
  normalizeDelimiterValue,
  INVALID_ADMIN_INPUT,
  csvDelimiterBase,
  "Invalid delimiter: expected a single non-quote character",
)
  .optional()
  .default(",")
  .describe("Column delimiter character (default: comma)");

export const CsvSampleRowsDefault100Field = buildValidatedPreprocessSchema(
  coerceCsvSampleRows,
  INVALID_ADMIN_INPUT,
  csvSampleRowsBase,
  "Invalid sampleRows: expected an integer between 1 and 1000",
)
  .optional()
  .default(100)
  .describe("Number of rows to sample for type inference (default: 100)");

export const isCsvSparseArray = (arr: unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

export type CsvArgItem =
  | { kind: "scalar"; value: unknown }
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "invalid" };

export const classifyCsvArgItem = (item: unknown): CsvArgItem => {
  if (item === null || item === undefined) {
    return { kind: "invalid" };
  }
  if (typeof item !== "object") {
    return { kind: "scalar", value: item };
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    if (
      hasExtraContainerProperties(item, isUnknownArray(item)) ||
      hasForbiddenAdminOwnKeys(item)
    ) {
      return { kind: "invalid" };
    }
    if (isUnknownArray(item) && (item.length === 0 || isCsvSparseArray(item))) {
      return { kind: "invalid" };
    }
    const items = isUnknownArray(item) ? item : Array.from(item);
    if (
      items.length === 1 &&
      items[0] !== undefined &&
      items[0] !== null &&
      typeof items[0] !== "object"
    ) {
      return { kind: "scalar", value: items[0] };
    }
    return { kind: "invalid" };
  }
  if (isMapValue(item)) {
    if (hasForbiddenAdminOwnKeys(item)) {
      return { kind: "invalid" };
    }
    const extracted = extractSafeMapRecord(item);
    return isPlainZeroArgObject(extracted)
      ? { kind: "record", value: extracted }
      : { kind: "invalid" };
  }
  if (isPlainZeroArgObject(item)) {
    const copied = copySafePlainRecord(item);
    return typeof copied === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: copied };
  }
  return { kind: "invalid" };
};

export const hasBlankCsvOptionValue = (
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean =>
  keys.some((k) => {
    const val = record[k];
    return (
      val !== undefined &&
      val !== null &&
      isBlankCsvFieldValue(val, {
        preserveTab: CSV_DELIMITER_KEYS_SET.has(k),
        treatQuotedEmptyAsBlank: false,
      })
    );
  });

export const isBlankCsvFieldValue = (
  val: unknown,
  options: { preserveTab: boolean; treatQuotedEmptyAsBlank: boolean },
): boolean => {
  const unwrapped = unwrapAdminScalarItem(val);
  if (typeof unwrapped !== "string") {
    return false;
  }
  if (
    options.preserveTab &&
    (unwrapped === "\t" ||
      unwrapped === "\\t" ||
      unwrapped === '"\t"' ||
      unwrapped === "'\t'" ||
      unwrapped === "`\t`" ||
      unwrapped === '"\\t"' ||
      unwrapped === "'\\t'" ||
      unwrapped === "`\\t`")
  ) {
    return false;
  }
  const trimmed = unwrapped.trim();
  if (trimmed === "") {
    return true;
  }
  return (
    options.treatQuotedEmptyAsBlank &&
    (trimmed === '""' || trimmed === "''" || trimmed === "``")
  );
};

export const pruneBlankAliasesInPopulatedGroups = (
  record: Record<string, unknown>,
  groups: readonly {
    keys: readonly string[];
    preserveTab: boolean;
    treatQuotedEmptyAsBlank: boolean;
  }[],
): void => {
  for (const { keys, preserveTab, treatQuotedEmptyAsBlank } of groups) {
    const hasPopulated = keys.some((k) => {
      const val = record[k];
      return (
        val !== undefined &&
        !isBlankCsvFieldValue(val, { preserveTab, treatQuotedEmptyAsBlank })
      );
    });
    if (!hasPopulated) {
      continue;
    }
    for (const k of keys) {
      const val = record[k];
      if (
        val !== undefined &&
        isBlankCsvFieldValue(val, { preserveTab, treatQuotedEmptyAsBlank })
      ) {
        Reflect.deleteProperty(record, k);
      }
    }
  }
};

export const pruneBlankOptionalAliasesWhenCanonicalUnset = (
  record: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
  options: { preserveTab: boolean; treatQuotedEmptyAsBlank: boolean },
): void => {
  if (record[canonicalKey] !== undefined) {
    return;
  }
  for (const aliasKey of aliasKeys) {
    const val = record[aliasKey];
    if (val !== undefined && isBlankCsvFieldValue(val, options)) {
      Reflect.deleteProperty(record, aliasKey);
    }
  }
};
