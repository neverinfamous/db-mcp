/**
 * Dual-Schema Input Preprocessing & Normalization for CSV Virtual Table Tools
 *
 * Isolates non-plain-object guards, container/positional unwrapping,
 * null/blank field stripping, and alias resolution so exported MCP registration
 * schemas remain pure `.strict()` `ZodObject` definitions while handler
 * validation schemas preserve full flexibility and reject hostile payloads.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDirtyAdminValue } from "../admin/admin-input-guards.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
} from "../admin/backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
} from "../admin/integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCsvCodeModeAliases,
  normalizeCsvPathForComparison,
} from "./csv-conflict-helpers.js";
import {
  classifyCsvArgItem,
  type CsvArgItem,
  coerceCsvSampleRows,
  CSV_ALL_DELIMITER_KEYS,
  CSV_ALL_HEADER_KEYS,
  CSV_ALL_PATH_KEYS,
  CSV_ALL_SAMPLE_ROWS_KEYS,
  CSV_ALL_SCHEMA_KEYS,
  CSV_ALL_TABLE_KEYS,
  CSV_DELIMITER_ALIAS_KEYS,
  CSV_HEADER_ALIAS_KEYS,
  CSV_PATH_ALIAS_KEYS,
  CSV_SAMPLE_ROWS_ALIAS_KEYS,
  CSV_TABLE_ALIAS_KEYS,
  isCsvSparseArray,
  pruneBlankAliasesInPopulatedGroups,
  pruneBlankOptionalAliasesWhenCanonicalUnset,
} from "./csv-fields.js";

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

const CREATE_CSV_OPTIONAL_KEYS = [
  ...CSV_ALL_TABLE_KEYS,
  ...CSV_ALL_SCHEMA_KEYS,
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_HEADER_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
] as const;

const ANALYZE_CSV_OPTIONAL_KEYS = [
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_HEADER_KEYS,
  ...CSV_ALL_SAMPLE_ROWS_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
] as const;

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

const isLikelyCsvPath = (val: unknown): boolean => {
  if (typeof val !== "string") {
    return false;
  }
  const trimmed = val.trim().replace(/^["']|["']$/g, "");
  return (
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /\.(csv|tsv|txt|dat)$/i.test(trimmed)
  );
};

const unwrapSingleCsvArgItem = (item: CsvArgItem): unknown => {
  if (item.kind === "invalid") {
    return INVALID_ADMIN_INPUT;
  }
  if (item.kind === "record") {
    return item.value;
  }
  return { filePath: item.value };
};

const hasAnyKeyPopulated = (
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean => keys.some((k) => record[k] !== undefined && record[k] !== null);

const normalizeTrimmedString = (val: unknown): unknown => {
  const item = classifyCsvArgItem(val);
  return item.kind === "scalar" && typeof item.value === "string"
    ? item.value.trim()
    : val;
};

const recordValuesMatchScalar = (
  record: Record<string, unknown>,
  keys: readonly string[],
  scalarVal: unknown,
  normalizeFn: (val: unknown) => unknown,
): boolean => {
  const normalizedScalar = normalizeFn(scalarVal);
  if (typeof normalizedScalar !== "string" || normalizedScalar === "") {
    return false;
  }
  return keys.every((k) => {
    const val = record[k];
    if (val === undefined || val === null) {
      return true;
    }
    const normalizedVal = normalizeFn(val);
    return (
      typeof normalizedVal === "string" && normalizedVal === normalizedScalar
    );
  });
};

const unwrapCreateCsvContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (
      hasExtraContainerProperties(rawVal, isUnknownArray(rawVal)) ||
      (isUnknownArray(rawVal) && isCsvSparseArray(rawVal))
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    if (rawList.length === 0) return {};
    if (rawList.length > 5) return INVALID_ADMIN_INPUT;
    const items = rawList.map(classifyCsvArgItem);
    if (items.some((item) => item.kind === "invalid")) {
      return INVALID_ADMIN_INPUT;
    }
    const first = items[0];
    if (!first) return {};
    if (items.length === 1) return unwrapSingleCsvArgItem(first);

    const second = items[1];
    if (items.length === 2 && second !== undefined) {
      if (first.kind === "scalar" && second.kind === "record") {
        if (isLikelyCsvPath(first.value)) {
          if (
            !hasAnyKeyPopulated(second.value, CSV_ALL_PATH_KEYS) ||
            recordValuesMatchScalar(
              second.value,
              CSV_ALL_PATH_KEYS,
              first.value,
              normalizeCsvPathForComparison,
            )
          ) {
            return { ...second.value, filePath: first.value };
          }
          return INVALID_ADMIN_INPUT;
        }
        return !hasAnyKeyPopulated(second.value, CSV_ALL_TABLE_KEYS) ||
          recordValuesMatchScalar(
            second.value,
            CSV_ALL_TABLE_KEYS,
            first.value,
            normalizeTrimmedString,
          )
          ? { ...second.value, tableName: first.value }
          : INVALID_ADMIN_INPUT;
      }
      if (first.kind === "record" && second.kind === "scalar") {
        if (isLikelyCsvPath(second.value)) {
          return !hasAnyKeyPopulated(first.value, CSV_ALL_PATH_KEYS) ||
            recordValuesMatchScalar(
              first.value,
              CSV_ALL_PATH_KEYS,
              second.value,
              normalizeCsvPathForComparison,
            )
            ? { ...first.value, filePath: second.value }
            : INVALID_ADMIN_INPUT;
        }
        if (!hasAnyKeyPopulated(first.value, CSV_ALL_PATH_KEYS)) {
          return { ...first.value, filePath: second.value };
        }
        return !hasAnyKeyPopulated(first.value, CSV_ALL_TABLE_KEYS) ||
          recordValuesMatchScalar(
            first.value,
            CSV_ALL_TABLE_KEYS,
            second.value,
            normalizeTrimmedString,
          )
          ? { ...first.value, tableName: second.value }
          : INVALID_ADMIN_INPUT;
      }
    }

    if (items.some((item) => item.kind === "record")) {
      return INVALID_ADMIN_INPUT;
    }

    const scalars = items.map((item) =>
      item.kind === "scalar" ? item.value : undefined,
    );
    const [s0, s1, s2, s3, s4] = scalars;
    const isBoolText = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 0 ||
      v === 1 ||
      v === 0n ||
      v === 1n ||
      (typeof v === "string" &&
        typeof coerceOptimizeBoolean(v) === "boolean");
    const out: Record<string, unknown> = {};
    const schemaFirst =
      scalars.length >= 3 &&
      !isLikelyCsvPath(s0) &&
      !isLikelyCsvPath(s1) &&
      isLikelyCsvPath(s2);
    if (schemaFirst) {
      if (s0 !== undefined) out["schema"] = s0;
      if (s1 !== undefined) out["tableName"] = s1;
      if (s2 !== undefined) out["filePath"] = s2;
      if (
        s3 !== undefined &&
        s4 === undefined &&
        typeof s3 === "string" &&
        !isBoolText(s3) &&
        (s3 === "\\t" || s3.length === 1)
      ) {
        out["delimiter"] = s3;
        return out;
      }
      if (s3 !== undefined) out["header"] = s3;
      if (s4 !== undefined) out["delimiter"] = s4;
      return out;
    }
    const reversed = isLikelyCsvPath(s0) && !isLikelyCsvPath(s1);
    if (reversed) {
      if (s0 !== undefined) out["filePath"] = s0;
      if (s1 !== undefined) out["tableName"] = s1;
    } else {
      if (s0 !== undefined) out["tableName"] = s0;
      if (s1 !== undefined) out["filePath"] = s1;
    }
    if (
      s2 !== undefined &&
      s3 === undefined &&
      s4 === undefined &&
      typeof s2 === "string" &&
      !isBoolText(s2) &&
      (s2 === "\\t" || s2.length === 1)
    ) {
      out["delimiter"] = s2;
      return out;
    }
    if (s2 !== undefined) out["header"] = s2;
    if (s3 !== undefined) out["delimiter"] = s3;
    if (s4 !== undefined) out["schema"] = s4;
    return out;
  }
  if (isPlainZeroArgObject(rawVal)) {
    return copySafePlainRecord(rawVal);
  }
  return INVALID_ADMIN_INPUT;
};

const unwrapAnalyzeCsvContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    if (isUnknownArray(rawVal) && isCsvSparseArray(rawVal)) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    if (rawList.length === 0) {
      return {};
    }
    if (rawList.length > 4) {
      return INVALID_ADMIN_INPUT;
    }
    const items = rawList.map(classifyCsvArgItem);
    if (items.some((item) => item.kind === "invalid")) {
      return INVALID_ADMIN_INPUT;
    }
    const first = items[0];
    if (!first) {
      return {};
    }
    if (items.length === 1) {
      return unwrapSingleCsvArgItem(first);
    }

    const second = items[1];
    if (items.length === 2 && second !== undefined) {
      if (first.kind === "scalar" && second.kind === "record") {
        return !hasAnyKeyPopulated(second.value, CSV_ALL_PATH_KEYS) ||
          recordValuesMatchScalar(
            second.value,
            CSV_ALL_PATH_KEYS,
            first.value,
            normalizeCsvPathForComparison,
          )
          ? { ...second.value, filePath: first.value }
          : INVALID_ADMIN_INPUT;
      }
      if (first.kind === "record" && second.kind === "scalar") {
        return !hasAnyKeyPopulated(first.value, CSV_ALL_PATH_KEYS) ||
          recordValuesMatchScalar(
            first.value,
            CSV_ALL_PATH_KEYS,
            second.value,
            normalizeCsvPathForComparison,
          )
          ? { ...first.value, filePath: second.value }
          : INVALID_ADMIN_INPUT;
      }
    }

    if (items.some((item) => item.kind === "record")) {
      return INVALID_ADMIN_INPUT;
    }

    const scalars = items.map((item) =>
      item.kind === "scalar" ? item.value : undefined,
    );
    const out: Record<string, unknown> = {};
    if (scalars[0] !== undefined) out["filePath"] = scalars[0];

    if (items.length === 2 && scalars[1] !== undefined) {
      const s1 = scalars[1];
      if (typeof coerceOptimizeBoolean(s1) === "boolean") {
        out["header"] = s1;
      } else if (typeof coerceCsvSampleRows(s1) === "number") {
        out["sampleRows"] = s1;
      } else if (
        typeof s1 === "string" &&
        (s1 === "\\t" || s1.length === 1)
      ) {
        out["delimiter"] = s1;
      } else {
        out["header"] = s1;
      }
      return out;
    }

    if (scalars[1] !== undefined) out["header"] = scalars[1];
    if (scalars[2] !== undefined) out["sampleRows"] = scalars[2];
    if (scalars[3] !== undefined) out["delimiter"] = scalars[3];
    return out;
  }
  if (isPlainZeroArgObject(rawVal)) {
    return copySafePlainRecord(rawVal);
  }
  return INVALID_ADMIN_INPUT;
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
