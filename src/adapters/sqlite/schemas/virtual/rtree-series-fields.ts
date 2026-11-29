/**
 * Field-Level Coercion, Validation & Alias Deduplication Helpers for R-Tree & Series Tools
 *
 * Wraps preprocessed field validators with `buildValidatedPreprocessSchema` so
 * sentinel symbols never leak as `"received symbol"`, and deduplicates matching
 * coerced Code Mode aliases before `.superRefine(rejectConflictingPragmaAliases)`.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  ADMIN_SCH_KEYS,
  INVALID_ADMIN_INPUT,
  isUnknownArray,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingCodeModeStringAliases } from "../admin/pragma-preprocess.js";
import {
  RTREE_DIM_ALIAS_KEYS,
  RTREE_ID_COL_ALIAS_KEYS,
  RTREE_TABLE_ALIAS_KEYS,
  SERIES_COL_ALIAS_KEYS,
  SERIES_STEP_ALIAS_KEYS,
} from "./rtree-series-aliases.js";

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const isSingleHoleSparseArray = (rawVal: unknown): boolean =>
  isUnknownArray(rawVal) && rawVal.length === 1 && !(0 in rawVal);

const coerceSeriesInteger = (rawVal: unknown): unknown => {
  if (isSingleHoleSparseArray(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapAdminScalarItem(rawVal);
  if (
    val === INVALID_ADMIN_INPUT ||
    val === undefined ||
    val === null ||
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : INVALID_ADMIN_INPUT;
  }
  if (typeof val === "number") {
    if (!Number.isSafeInteger(val)) return INVALID_ADMIN_INPUT;
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") {
      return rawVal;
    }
    const trimmed = stripBalancedOuterQuotes(rawTrimmed);
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num) || !Number.isSafeInteger(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Coerce scalar containers, safe bigints, and decimal integer strings for R-Tree `dimensions` (rejects null/undefined). */
export const coerceRtreeDimensions = coerceSeriesInteger;

/** Coerce scalar containers, safe bigints, and decimal integer strings for optional series integers (rejects null/undefined). */
export const coerceOptionalSeriesInt = coerceSeriesInteger;

/** Coerce scalar containers, safe bigints, and decimal integer strings for required series `start`/`stop`. */
export const coerceRequiredSeriesInt = coerceSeriesInteger;

/** Handler-side optional integer field for R-Tree `dimensions` without embedded default. */
export const OptionalRtreeDimensions = buildValidatedPreprocessSchema(
  coerceRtreeDimensions,
  INVALID_ADMIN_INPUT,
  z
    .number()
    .int()
    .min(1, "Dimensions must be at least 1")
    .max(5, "Dimensions cannot exceed 5"),
  "Invalid dimensions: expected an integer between 1 and 5",
).optional();

/** Post-preprocess R-Tree `dimensions` field defaulting to 2. */
export const RtreeDimensionsField = OptionalRtreeDimensions.default(2);

const SAFE_SERIES_INT_MSG = "Series integer must be within safe integer bounds";

const SafeSeriesIntSchema = z
  .number()
  .int()
  .refine((val) => Number.isSafeInteger(val), { message: SAFE_SERIES_INT_MSG });

/** Handler-side optional integer field for series `start`, `stop`, and `step` aliases. */
export const OptionalSeriesInt = buildValidatedPreprocessSchema(
  coerceOptionalSeriesInt,
  INVALID_ADMIN_INPUT,
  SafeSeriesIntSchema,
  "Invalid series integer: expected a safe integer",
).optional();

/** Post-preprocess required integer field for series `start` and `stop`. */
export const RequiredSeriesInt = buildValidatedPreprocessSchema(
  coerceRequiredSeriesInt,
  INVALID_ADMIN_INPUT,
  SafeSeriesIntSchema,
  "Invalid series integer: expected a safe integer",
);

/** Post-preprocess optional non-zero `step` alias field. */
export const OptionalNonZeroStepField = buildValidatedPreprocessSchema(
  coerceOptionalSeriesInt,
  INVALID_ADMIN_INPUT,
  SafeSeriesIntSchema.refine((val) => val !== 0, {
    message: "Step cannot be zero",
  }),
  "Invalid step: expected a non-zero safe integer",
).optional();

/** Post-preprocess `step` field defaulting to 1 after null/undefined omission. */
export const SeriesStepField = OptionalNonZeroStepField.default(1);

const unwrapRtreeOrSeriesRequiredScalarString = (val: unknown): unknown => {
  if (isSingleHoleSparseArray(val)) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapScalarFieldOrRejectObject(val, false);
  return unwrapped ?? INVALID_ADMIN_INPUT;
};

/** Handler-side required table identifier field unwrapping clean scalar containers. */
export const rtreeSeriesTableNameField = buildValidatedPreprocessSchema(
  unwrapRtreeOrSeriesRequiredScalarString,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

/** Handler-side optional schema identifier field unwrapping clean scalar containers. */
export const rtreeSeriesSchemaField = buildValidatedPreprocessSchema(
  unwrapRtreeOrSeriesRequiredScalarString,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
).optional();

/** Handler-side column identifier field unwrapping clean scalar containers. */
export const rtreeSeriesColumnField = buildValidatedPreprocessSchema(
  unwrapRtreeOrSeriesRequiredScalarString,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Column name cannot be empty")
    .max(100, "Column name exceeds maximum allowed length of 100 characters"),
  "Invalid column name: expected a non-empty string",
);

function deduplicateMatchingCodeModeNumericAliases(
  record: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
  coerceFn: (val: unknown) => unknown,
): void {
  const canon = coerceFn(record[canonicalKey]);
  if (typeof canon !== "number" || !Number.isInteger(canon)) {
    return;
  }
  for (const key of aliasKeys) {
    if (!(key in record)) {
      continue;
    }
    const aliasVal = coerceFn(record[key]);
    if (
      typeof aliasVal === "number" &&
      Number.isInteger(aliasVal) &&
      Object.is(aliasVal, canon)
    ) {
      Reflect.deleteProperty(record, key);
    }
  }
}

/** Remove redundant matching Code Mode aliases for `sqlite_create_rtree_table`. */
export function deduplicateMatchingRtreeCodeModeAliases(
  record: Record<string, unknown>,
): void {
  deduplicateMatchingCodeModeStringAliases(
    record,
    "tableName",
    RTREE_TABLE_ALIAS_KEYS,
  );
  deduplicateMatchingCodeModeStringAliases(record, "schema", ADMIN_SCH_KEYS);
  deduplicateMatchingCodeModeStringAliases(
    record,
    "idColumn",
    RTREE_ID_COL_ALIAS_KEYS,
  );
  deduplicateMatchingCodeModeNumericAliases(
    record,
    "dimensions",
    RTREE_DIM_ALIAS_KEYS,
    coerceRtreeDimensions,
  );
}

/** Remove redundant matching Code Mode aliases for `sqlite_create_series_table`. */
export function deduplicateMatchingSeriesCodeModeAliases(
  record: Record<string, unknown>,
): void {
  deduplicateMatchingCodeModeStringAliases(
    record,
    "tableName",
    RTREE_TABLE_ALIAS_KEYS,
  );
  deduplicateMatchingCodeModeStringAliases(record, "schema", ADMIN_SCH_KEYS);
  deduplicateMatchingCodeModeStringAliases(
    record,
    "columnName",
    SERIES_COL_ALIAS_KEYS,
  );
  deduplicateMatchingCodeModeNumericAliases(
    record,
    "start",
    ["from"],
    coerceRequiredSeriesInt,
  );
  deduplicateMatchingCodeModeNumericAliases(
    record,
    "stop",
    ["to", "end"],
    coerceRequiredSeriesInt,
  );
  deduplicateMatchingCodeModeNumericAliases(
    record,
    "step",
    SERIES_STEP_ALIAS_KEYS,
    coerceOptionalSeriesInt,
  );
}
