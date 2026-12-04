/**
 * Shared Container, Conflict-Assertion, Normalization & Merging Helpers
 * for Code Mode `admin.createCsvTable` and `admin.analyzeCsvSchema`
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { normalizeCsvPathForComparison } from "../../../../adapters/sqlite/schemas/virtual/csv-conflict-helpers.js";
import {
  coerceCsvSampleRows,
  CSV_ALL_DELIMITER_KEYS,
  CSV_ALL_HEADER_KEYS,
  CSV_ALL_PATH_KEYS,
  CSV_ALL_SAMPLE_ROWS_KEYS,
  CSV_ALL_SCHEMA_KEYS,
  CSV_ALL_TABLE_KEYS,
  normalizeDelimiterValue,
  preprocessCsvHeader,
} from "../../../../adapters/sqlite/schemas/virtual/csv-fields.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  defineProp,
  identifiersEqual,
  isBlankLiteral,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";
import {
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
} from "./pragma-optimize-helpers.js";

export const CREATE_CSV_STRING_CAMEL_KEYS = new Set<string>([
  ...CSV_ALL_TABLE_KEYS,
  ...CSV_ALL_SCHEMA_KEYS,
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
]);

export const ANALYZE_CSV_STRING_CAMEL_KEYS = new Set<string>([
  ...CSV_ALL_PATH_KEYS,
  ...CSV_ALL_DELIMITER_KEYS,
]);

export interface CsvConflictSpec {
  readonly keys: readonly string[];
  readonly label: string;
  readonly match: (a: unknown, b: unknown) => boolean;
}

export const unquoteCsvOuter = (s: string): string => {
  const trimmed = s.trim();
  const q = trimmed.slice(0, 1);
  if (
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

export const unquoteLower = (s: string): string =>
  unquoteCsvOuter(s).trim().toLowerCase();

export const isCsvBoolLiteral = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 0 ||
  v === 1 ||
  v === 0n ||
  v === 1n ||
  (typeof v === "string" &&
    ["true", "false", "0", "1", "yes", "no", "on", "off"].includes(
      unquoteLower(v),
    ));

export const isLikelyCsvPath = (val: unknown): boolean => {
  if (typeof val !== "string") {
    return false;
  }
  const clean = unquoteCsvOuter(val).trim();
  return /[\\/]/.test(clean) || /\.(csv|tsv|txt|dat)$/i.test(clean);
};

export const isMainOrTempSchemaLiteral = (val: unknown): boolean => {
  if (typeof val !== "string") {
    return false;
  }
  const lower = unquoteLower(val);
  return lower === "main" || lower === "temp";
};

const headerValuesEqual = (a: unknown, b: unknown): boolean => {
  const na = preprocessCsvHeader(a);
  const nb = preprocessCsvHeader(b);
  return typeof na === "boolean" && typeof nb === "boolean" && na === nb;
};

const sampleRowsValuesEqual = (a: unknown, b: unknown): boolean => {
  const na = coerceCsvSampleRows(a);
  const nb = coerceCsvSampleRows(b);
  return typeof na === "number" && typeof nb === "number" && Object.is(na, nb);
};

const delimiterValuesEqual = (a: unknown, b: unknown): boolean => {
  const na = normalizeDelimiterValue(a);
  const nb = normalizeDelimiterValue(b);
  return typeof na === "string" && typeof nb === "string" && na === nb && na !== "";
};

const pathValuesEqual = (a: unknown, b: unknown): boolean => {
  const na = normalizeCsvPathForComparison(a);
  const nb = normalizeCsvPathForComparison(b);
  return (
    typeof na === "string" && typeof nb === "string" && na !== "" && na === nb
  );
};

export const CSV_FIELD_CONFLICT_SPECS: Record<string, CsvConflictSpec> = {
  tableName: {
    keys: CSV_ALL_TABLE_KEYS,
    label: "tableName",
    match: valuesTrimEqual,
  },
  schema: {
    keys: CSV_ALL_SCHEMA_KEYS,
    label: "schema",
    match: identifiersEqual,
  },
  filePath: {
    keys: CSV_ALL_PATH_KEYS,
    label: "filePath",
    match: pathValuesEqual,
  },
  header: {
    keys: CSV_ALL_HEADER_KEYS,
    label: "header",
    match: headerValuesEqual,
  },
  delimiter: {
    keys: CSV_ALL_DELIMITER_KEYS,
    label: "delimiter",
    match: delimiterValuesEqual,
  },
  sampleRows: {
    keys: CSV_ALL_SAMPLE_ROWS_KEYS,
    label: "sampleRows",
    match: sampleRowsValuesEqual,
  },
};

export const hasPopulatedCsvKey = (
  opts: Record<string, unknown>,
  keys: readonly string[],
): boolean => keys.some((k) => opts[k] !== undefined && opts[k] !== null);

const CSV_KEY_TO_CONFLICT_SPEC = new Map<
  string,
  { canonicalKey: string; spec: CsvConflictSpec }
>(
  Object.entries(CSV_FIELD_CONFLICT_SPECS).flatMap(([canonicalKey, spec]) =>
    spec.keys.map((key) => [key, { canonicalKey, spec }] as const),
  ),
);

const CSV_DELIMITER_KEY_SET: ReadonlySet<string> = new Set(
  CSV_ALL_DELIMITER_KEYS,
);

const isBlankFieldVal = (key: string, val: unknown): boolean => {
  if (typeof val !== "string") {
    return false;
  }
  if (CSV_DELIMITER_KEY_SET.has(key) && val === "\t") {
    return false;
  }
  return isBlankLiteral(val);
};

export const assertNoCsvKeyConflict = (
  opts: Record<string, unknown>,
  canonicalKey: string,
  positionalVal: unknown,
): void => {
  const spec = CSV_FIELD_CONFLICT_SPECS[canonicalKey];
  if (!spec) {
    return;
  }
  const positionalIsBlank = isBlankFieldVal(canonicalKey, positionalVal);
  for (const key of spec.keys) {
    const existing = opts[key];
    if (existing === undefined || existing === null) {
      continue;
    }
    if (
      positionalIsBlank ||
      isBlankFieldVal(key, existing) ||
      !spec.match(existing, positionalVal)
    ) {
      throw new ValidationError(
        `Conflicting ${spec.label} arguments: positional argument and '${key}' option both specify different values`,
      );
    }
  }
};

/** Reject any blank option string overrides when positional arguments are also supplied. */
export const assertNoBlankPositionalOptions = (
  opts: Record<string, unknown>,
): void => {
  for (const [key, value] of Object.entries(opts)) {
    if (typeof value === "string" && isBlankFieldVal(key, value)) {
      throw new ValidationError(
        `Blank '${key}' option override is not permitted when passing positional arguments`,
      );
    }
  }
};

const mergeSingleCsvOptionRecord = (
  normalized: Record<string, unknown>,
  merged: Record<string, unknown>,
  stringCamelKeys: ReadonlySet<string>,
): void => {
  for (const [k, v] of Object.entries(normalized)) {
    if (v === undefined) {
      continue;
    }
    if (
      !Object.hasOwn(merged, k) ||
      merged[k] === undefined ||
      merged[k] === null
    ) {
      defineProp(merged, k, v);
      continue;
    }
    if (v === null || Object.is(merged[k], v)) {
      continue;
    }
    if (stringCamelKeys.has(k) && isBlankFieldVal(k, v)) {
      continue;
    }
    if (stringCamelKeys.has(k) && isBlankFieldVal(k, merged[k])) {
      defineProp(merged, k, v);
      continue;
    }
    throw new ValidationError(
      `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
    );
  }
};

const applyMultiCsvOptionEntry = (
  k: string,
  v: unknown,
  merged: Record<string, unknown>,
  groupSeen: Map<string, { val: unknown; spec: CsvConflictSpec }>,
): void => {
  if (v === undefined) {
    return;
  }
  if (typeof v === "string" && isBlankFieldVal(k, v)) {
    throw new ValidationError(
      `Blank '${k}' override is not permitted across multiple CSV options objects`,
    );
  }
  const groupEntry = CSV_KEY_TO_CONFLICT_SPEC.get(k);
  if (groupEntry !== undefined && v !== null) {
    const prevGroup = groupSeen.get(groupEntry.canonicalKey);
    if (prevGroup !== undefined) {
      if (!groupEntry.spec.match(prevGroup.val, v)) {
        throw new ValidationError(
          `Conflicting options '${groupEntry.canonicalKey}' values: specify only one ${groupEntry.canonicalKey} or ensure they match`,
        );
      }
    } else {
      groupSeen.set(groupEntry.canonicalKey, {
        val: v,
        spec: groupEntry.spec,
      });
    }
  }
  if (
    !Object.hasOwn(merged, k) ||
    merged[k] === undefined ||
    merged[k] === null
  ) {
    defineProp(merged, k, v);
    return;
  }
  if (
    v === null ||
    Object.is(merged[k], v) ||
    groupEntry?.spec.match(merged[k], v) === true
  ) {
    return;
  }
  throw new ValidationError(
    `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
  );
};

const mergeCsvOptionRecords = (
  records: readonly Record<string, unknown>[],
  stringCamelKeys: ReadonlySet<string>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  if (records.length <= 1) {
    for (const rec of records) {
      mergeSingleCsvOptionRecord(
        normalizePragmaObjectArg(rec, stringCamelKeys),
        merged,
        stringCamelKeys,
      );
    }
    return merged;
  }

  const groupSeen = new Map<string, { val: unknown; spec: CsvConflictSpec }>();
  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, stringCamelKeys);
    for (const [k, v] of Object.entries(normalized)) {
      applyMultiCsvOptionEntry(k, v, merged, groupSeen);
    }
  }
  return merged;
};

const unwrapCsvMultiArgItem = (item: unknown): unknown => {
  if (item === null || item === undefined) {
    throw new ValidationError(
      "Invalid CSV argument: positional arguments cannot be null or undefined",
    );
  }
  if (typeof item !== "object") {
    return item;
  }
  if (hasDirtyAdminValue(item, new WeakSet(), true, true)) {
    throw new ValidationError("Invalid dirty or cyclic CSV argument");
  }
  if (Array.isArray(item) || isSetObj(item)) {
    const isArr = Array.isArray(item);
    if (
      hasExtraContainerProperties(item, isArr) ||
      (isArr && isSparseArray(item)) ||
      hasForbiddenAdminOwnKeys(item)
    ) {
      throw new ValidationError("Invalid dirty or sparse container argument");
    }
    const items = isArr ? item : Array.from(item);
    if (
      items.length !== 1 ||
      items[0] === undefined ||
      items[0] === null ||
      (typeof items[0] === "object" && !isPlainArgRecord(items[0]))
    ) {
      throw new ValidationError(
        "Invalid CSV container argument: expected a single scalar or plain options record",
      );
    }
    return items[0];
  }
  if (isMapObj(item)) {
    if (isDirtyMap(item)) {
      throw new ValidationError("Invalid dirty Map argument");
    }
    const plain = mapToSafePlainObject(item);
    if (!isPlainArgRecord(plain)) {
      throw new ValidationError("Invalid Map entry value in CSV options");
    }
    return plain;
  }
  if (!isPlainArgRecord(item)) {
    throw new ValidationError(
      "Invalid CSV argument: expected scalar, clean container, or plain options object",
    );
  }
  return item;
};

/** Unwrap, partition, and merge plain options records and positional arguments for CSV Code Mode tools. */
export const prepareCsvArgs = (
  args: readonly unknown[],
  stringCamelKeys: ReadonlySet<string>,
): { opts: Record<string, unknown>; positionals: unknown[] } => {
  const unwrapped = args.map(unwrapCsvMultiArgItem);
  const { records, positionals } = partitionRecordsAndPositionals(unwrapped);
  const opts = mergeCsvOptionRecords(records, stringCamelKeys);
  return { opts, positionals };
};
