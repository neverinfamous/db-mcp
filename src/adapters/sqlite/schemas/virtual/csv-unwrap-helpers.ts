import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
} from "../admin/backup-analyze-preprocess.js";
import { coerceOptimizeBoolean } from "../admin/integrity-optimize-preprocess.js";
import { normalizeCsvPathForComparison } from "./csv-conflict-helpers.js";
import {
  classifyCsvArgItem,
  type CsvArgItem,
  coerceCsvSampleRows,
  CSV_ALL_PATH_KEYS,
  CSV_ALL_SCHEMA_KEYS,
  CSV_ALL_TABLE_KEYS,
  CSV_ALL_HEADER_KEYS,
  CSV_ALL_DELIMITER_KEYS,
  CSV_ALL_SAMPLE_ROWS_KEYS,
  hasBlankCsvOptionValue,
  isCsvSparseArray,
} from "./csv-fields.js";

export const CREATE_CSV_OPTIONAL_KEYS = [
  ...CSV_ALL_TABLE_KEYS,
  ...CSV_ALL_SCHEMA_KEYS,
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_HEADER_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
] as const;

export const ANALYZE_CSV_OPTIONAL_KEYS = [
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_HEADER_KEYS,
  ...CSV_ALL_SAMPLE_ROWS_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
] as const;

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

const mergeScalarIntoCsvRecord = (
  record: Record<string, unknown>,
  scalarVal: unknown,
  canonicalKey: string,
  groupKeys: readonly string[],
  normalizeFn: (val: unknown) => unknown,
): unknown =>
  !hasAnyKeyPopulated(record, groupKeys) ||
  recordValuesMatchScalar(record, groupKeys, scalarVal, normalizeFn)
    ? { ...record, [canonicalKey]: scalarVal }
    : INVALID_ADMIN_INPUT;

const mergeCreateScalarAndRecord = (
  scalarVal: unknown,
  record: Record<string, unknown>,
  scalarFirst: boolean,
): unknown => {
  if (hasBlankCsvOptionValue(record, CREATE_CSV_OPTIONAL_KEYS)) {
    return INVALID_ADMIN_INPUT;
  }
  if (isLikelyCsvPath(scalarVal)) {
    return mergeScalarIntoCsvRecord(
      record,
      scalarVal,
      "filePath",
      CSV_ALL_PATH_KEYS,
      normalizeCsvPathForComparison,
    );
  }
  if (!scalarFirst && !hasAnyKeyPopulated(record, CSV_ALL_PATH_KEYS)) {
    return { ...record, filePath: scalarVal };
  }
  return mergeScalarIntoCsvRecord(
    record,
    scalarVal,
    "tableName",
    CSV_ALL_TABLE_KEYS,
    normalizeTrimmedString,
  );
};

const isCsvBoolText = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 0 ||
  v === 1 ||
  v === 0n ||
  v === 1n ||
  (typeof v === "string" && typeof coerceOptimizeBoolean(v) === "boolean");

const unwrapCreateCsvScalars = (scalars: readonly unknown[]): unknown => {
  const [s0, s1, s2, s3, s4] = scalars;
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
      !isCsvBoolText(s3) &&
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
    !isCsvBoolText(s2) &&
    (s2 === "\\t" || s2.length === 1)
  ) {
    out["delimiter"] = s2;
    return out;
  }
  if (s2 !== undefined) out["header"] = s2;
  if (s3 !== undefined) out["delimiter"] = s3;
  if (s4 !== undefined) out["schema"] = s4;
  return out;
};

const classifyCsvContainerItems = (
  rawVal: unknown,
  maxItems: number,
): CsvArgItem[] | "empty" | "invalid" => {
  if (
    typeof rawVal !== "object" ||
    rawVal === null ||
    hasExtraContainerProperties(rawVal, isUnknownArray(rawVal)) ||
    (isUnknownArray(rawVal) && isCsvSparseArray(rawVal))
  ) {
    return "invalid";
  }
  const rawList = isUnknownArray(rawVal)
    ? rawVal
    : isSetValue(rawVal)
      ? Array.from(rawVal)
      : [];
  if (rawList.length === 0) return "empty";
  if (
    rawList.length > maxItems ||
    rawList.some((elem) => isUnknownArray(elem) || isSetValue(elem))
  ) {
    return "invalid";
  }
  const items = rawList.map(classifyCsvArgItem);
  return items.some((item) => item.kind === "invalid") ? "invalid" : items;
};

export const unwrapCreateCsvContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (!isUnknownArray(rawVal) && !isSetValue(rawVal)) {
    return isPlainZeroArgObject(rawVal)
      ? copySafePlainRecord(rawVal)
      : INVALID_ADMIN_INPUT;
  }
  const items = classifyCsvContainerItems(rawVal, 5);
  if (items === "empty") return {};
  if (items === "invalid") return INVALID_ADMIN_INPUT;
  const first = items[0];
  if (!first) return {};
  if (items.length === 1) return unwrapSingleCsvArgItem(first);
  const second = items[1];
  if (items.length === 2 && second !== undefined) {
    if (first.kind === "scalar" && second.kind === "record") {
      return mergeCreateScalarAndRecord(first.value, second.value, true);
    }
    if (first.kind === "record" && second.kind === "scalar") {
      return mergeCreateScalarAndRecord(second.value, first.value, false);
    }
  }
  if (items.some((item) => item.kind === "record")) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapCreateCsvScalars(
    items.map((item) => (item.kind === "scalar" ? item.value : undefined)),
  );
};

const unwrapAnalyzeCsvPair = (
  first: CsvArgItem,
  second: CsvArgItem,
): unknown => {
  if (first.kind === "scalar" && second.kind === "record") {
    return hasBlankCsvOptionValue(second.value, ANALYZE_CSV_OPTIONAL_KEYS)
      ? INVALID_ADMIN_INPUT
      : mergeScalarIntoCsvRecord(
          second.value,
          first.value,
          "filePath",
          CSV_ALL_PATH_KEYS,
          normalizeCsvPathForComparison,
        );
  }
  if (first.kind === "record" && second.kind === "scalar") {
    return hasBlankCsvOptionValue(first.value, ANALYZE_CSV_OPTIONAL_KEYS)
      ? INVALID_ADMIN_INPUT
      : mergeScalarIntoCsvRecord(
          first.value,
          second.value,
          "filePath",
          CSV_ALL_PATH_KEYS,
          normalizeCsvPathForComparison,
        );
  }
  return undefined;
};

const unwrapAnalyzeCsvScalars = (scalars: readonly unknown[]): unknown => {
  const out: Record<string, unknown> = {};
  if (scalars[0] !== undefined) out["filePath"] = scalars[0];
  if (scalars.length === 2 && scalars[1] !== undefined) {
    const s1 = scalars[1];
    if (typeof coerceOptimizeBoolean(s1) === "boolean") {
      out["header"] = s1;
    } else if (typeof coerceCsvSampleRows(s1) === "number") {
      out["sampleRows"] = s1;
    } else if (typeof s1 === "string" && (s1 === "\\t" || s1.length === 1)) {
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
};

export const unwrapAnalyzeCsvContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (!isUnknownArray(rawVal) && !isSetValue(rawVal)) {
    return isPlainZeroArgObject(rawVal)
      ? copySafePlainRecord(rawVal)
      : INVALID_ADMIN_INPUT;
  }
  const items = classifyCsvContainerItems(rawVal, 4);
  if (items === "empty") return {};
  if (items === "invalid") return INVALID_ADMIN_INPUT;
  const first = items[0];
  if (!first) return {};
  if (items.length === 1) return unwrapSingleCsvArgItem(first);
  const second = items[1];
  if (items.length === 2 && second !== undefined) {
    const paired = unwrapAnalyzeCsvPair(first, second);
    if (paired !== undefined) return paired;
  }
  if (items.some((item) => item.kind === "record")) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapAnalyzeCsvScalars(
    items.map((item) => (item.kind === "scalar" ? item.value : undefined)),
  );
};
