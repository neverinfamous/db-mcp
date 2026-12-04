/**
 * Normalize Column & Security Scan Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank normalization,
 * tuple/Map unwrapping, schema/table merging, and alias promotion so exported
 * MCP registration schemas (`JsonNormalizeColumnSchema`, `JsonSecurityScanSchema`)
 * remain pure `.strict()` `ZodObject` definitions while handler validation
 * enforces full semantic and OCC contracts.
 */

import { type AliasGroup } from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  coerceJsonbExpectedVersion,
  finalizePostShiftFilterAndContainers,
  hasDeepDirtyOrProto,
  prepareJsonbOrStorageRecord,
} from "./jsonb-storage-preprocess.js";
import { unwrapSingleStringContainer } from "./validate-merge-preprocess.js";
import {
  JSON_NORMALIZE_FORMAT_ALIASES,
  preprocessJsonNormalizeColumnDirectInput,
  preprocessJsonSecurityScanDirectInput,
} from "./normalize-security-direct-preprocess.js";

export {
  JSON_NORMALIZE_FORMAT_ALIASES,
  preprocessJsonNormalizeColumnDirectInput,
  preprocessJsonSecurityScanDirectInput,
};

/** Complete alias group list for `sqlite_json_normalize_column`. */
export const JSON_NORMALIZE_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "outputFormat", aliases: JSON_NORMALIZE_FORMAT_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
  { canonical: "expectedVersion", aliases: JSONB_CONVERT_VERSION_ALIASES },
];

/** Complete alias group list for `sqlite_json_security_scan`. */
export const JSON_SECURITY_SCAN_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSONB_TABLE_ALIASES },
  { canonical: "schema", aliases: JSONB_SCHEMA_ALIASES },
  { canonical: "column", aliases: JSONB_COLUMN_ALIASES },
  { canonical: "sampleSize", aliases: JSON_STORAGE_SAMPLE_SIZE_ALIASES },
  { canonical: "conditions", aliases: JSONB_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSONB_WHERE_ALIASES },
];

/**
 * [BOUNDARY] Strict coercer for `outputFormat` across registration and handler
 * validation: unwraps clean single-string containers, trims matching outer quotes,
 * lowercases, maps null/blank to `undefined`, and rejects dirty or non-string values.
 */
export const coerceNormalizeOutputFormat = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyOrProto(val, false)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const unwrapped = unwrapSingleStringContainer(val);
  if (unwrapped === INVALID_JSON_CORE_INPUT || typeof unwrapped !== "string") {
    return INVALID_JSON_CORE_INPUT;
  }
  const cleaned = unwrapped
    .trim()
    .replace(/^(['"`])(.*)\1$/, "$2")
    .trim()
    .toLowerCase();
  return cleaned;
};

/**
 * [BOUNDARY] Pre-shift sanitizer for `sqlite_json_normalize_column` handlers.
 * Enforces non-plain/dirty-container/`__proto__` guards and alias promotion
 * while keeping string `outputFormat` intact for attached-schema positional shift.
 */
export const prepareJsonNormalizeForShift = (
  rawVal: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  const safe = prepareJsonbOrStorageRecord(
    rawVal,
    "normalizeColumn",
    JSON_NORMALIZE_ALIAS_GROUPS,
    isCodeMode,
  );
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (Object.hasOwn(safe, "outputFormat")) {
    const rawFormat = safe["outputFormat"];
    if (rawFormat === null || rawFormat === undefined) {
      Reflect.deleteProperty(safe, "outputFormat");
    } else {
      const unwrapped = unwrapSingleStringContainer(rawFormat);
      if (
        unwrapped === INVALID_JSON_CORE_INPUT ||
        typeof unwrapped !== "string"
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
      safe["outputFormat"] = unwrapped;
    }
  }
  return safe;
};

/**
 * [BOUNDARY] Pre-shift sanitizer for `sqlite_json_security_scan` handlers.
 * Enforces non-plain/dirty-container/`__proto__` guards and alias promotion
 * without breaking attached-schema or dotted-table positional shifts.
 */
export const prepareJsonSecurityScanForShift = (
  rawVal: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT =>
  prepareJsonbOrStorageRecord(
    rawVal,
    "securityScan",
    JSON_SECURITY_SCAN_ALIAS_GROUPS,
    isCodeMode,
  );

/**
 * [BOUNDARY] Full idempotent preprocessor for `sqlite_json_normalize_column`.
 */
export const preprocessJsonNormalizeColumnInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonNormalizeColumnDirectInput(rawVal);
  }
  const safe = prepareJsonNormalizeForShift(rawVal, true);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe, true);
  if (typeof finalized === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (Object.hasOwn(finalized, "outputFormat")) {
    const coercedFormat = coerceNormalizeOutputFormat(
      finalized["outputFormat"],
    );
    if (coercedFormat === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (coercedFormat === undefined) {
      Reflect.deleteProperty(finalized, "outputFormat");
    } else {
      finalized["outputFormat"] = coercedFormat;
    }
  }
  if (
    Object.hasOwn(finalized, "expectedVersion") &&
    finalized["expectedVersion"] !== undefined
  ) {
    const coercedVersion = coerceJsonbExpectedVersion(
      finalized["expectedVersion"],
    );
    if (coercedVersion === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    finalized["expectedVersion"] = coercedVersion;
  }
  return finalized;
};

/**
 * [BOUNDARY] Full idempotent preprocessor for `sqlite_json_security_scan`.
 */
export const preprocessJsonSecurityScanInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonSecurityScanDirectInput(rawVal);
  }
  const safe = prepareJsonSecurityScanForShift(rawVal, true);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const finalized = finalizePostShiftFilterAndContainers(safe, true);
  if (typeof finalized === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const rawSample = finalized["sampleSize"];
  if (
    rawSample !== undefined &&
    (typeof rawSample === "object" || typeof rawSample === "boolean")
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  return finalized;
};
