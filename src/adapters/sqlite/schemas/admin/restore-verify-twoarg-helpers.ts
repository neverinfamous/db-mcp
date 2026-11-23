/**
 * Two-Argument Container Candidate Helpers for `sqlite_restore` Code Mode Validation
 *
 * Extracted from `restore-verify-preprocess.ts` to keep modules cohesive and <= 500 lines.
 */

import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminPathQuotes,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";
import { coerceOptimizeBoolean } from "./integrity-optimize-preprocess.js";

const RESTORE_ALL_PATH_KEYS_TWOARG = [
  "sourcePath",
  "source_path",
  "backupPath",
  "backup_path",
  "targetPath",
  "target_path",
  "outputPath",
  "output_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "source",
  "from",
  "backup",
] as const;

const RESTORE_ALL_PATH_SET = new Set<string>(RESTORE_ALL_PATH_KEYS_TWOARG);
const RESTORE_BOOL_SET = new Set<string>(["allowTriggers", "allow_triggers"]);

export type PairItemClassification =
  | { kind: "scalar"; value: unknown }
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "invalid" };

export const classifyContainerItem = (
  item: unknown,
): PairItemClassification => {
  if (typeof item !== "object" || item === null) {
    return { kind: "scalar", value: item };
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    return { kind: "invalid" };
  }
  if (isMapValue(item)) {
    const copied = extractSafeMapRecord(item);
    return typeof copied === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: copied };
  }
  if (isPlainZeroArgObject(item)) {
    const copied = copySafePlainRecord(item);
    return typeof copied === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: copied };
  }
  return { kind: "invalid" };
};

const isUnquotedBlankAdminString = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.trim() === "";
};

const defineRecordProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const copyOmittingKeys = (
  rec: Record<string, unknown>,
  omitKeys: ReadonlySet<string>,
  omitWhenUnquotedBlank: boolean,
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (
      omitKeys.has(k) &&
      (v === undefined ||
        v === null ||
        (omitWhenUnquotedBlank && isUnquotedBlankAdminString(v)))
    ) {
      continue;
    }
    defineRecordProp(copy, k, v);
  }
  return copy;
};

const hasRecordBoolConflict = (
  rec: Record<string, unknown>,
  posBool: boolean,
): boolean => {
  for (const key of ["allowTriggers", "allow_triggers"] as const) {
    const v = rec[key];
    if (v === undefined || v === null) {
      continue;
    }
    const coerced = coerceOptimizeBoolean(v);
    if (typeof coerced !== "boolean" || coerced !== posBool) {
      return true;
    }
  }
  return false;
};

const hasRecordPathConflict = (
  rec: Record<string, unknown>,
  posPath: unknown,
): boolean => {
  const posNorm = unwrapAdminPathQuotes(posPath);
  for (const key of RESTORE_ALL_PATH_KEYS_TWOARG) {
    const v = rec[key];
    if (v === undefined || v === null) {
      continue;
    }
    const optNorm = unwrapAdminPathQuotes(v);
    if (
      typeof posNorm !== "string" ||
      typeof optNorm !== "string" ||
      posNorm === "" ||
      optNorm === "" ||
      optNorm !== posNorm
    ) {
      return true;
    }
  }
  return false;
};

const extractScalarRecordRestoreCandidate = (
  scalarRaw: unknown,
  rec: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  const scalar = unwrapAdminScalarItem(scalarRaw);
  const posBool = coerceOptimizeBoolean(scalar);
  if (typeof posBool === "boolean") {
    if (hasRecordBoolConflict(rec, posBool)) {
      return INVALID_ADMIN_INPUT;
    }
    const hasBoolOpt =
      (rec["allowTriggers"] !== undefined && rec["allowTriggers"] !== null) ||
      (rec["allow_triggers"] !== undefined && rec["allow_triggers"] !== null);
    if (hasBoolOpt) {
      return rec;
    }
    const cleaned = copyOmittingKeys(rec, RESTORE_BOOL_SET, false);
    defineRecordProp(cleaned, "allowTriggers", scalarRaw);
    return cleaned;
  }

  const hasAnyPath = RESTORE_ALL_PATH_KEYS_TWOARG.some(
    (k) => rec[k] !== undefined && rec[k] !== null,
  );
  if (isUnquotedBlankAdminString(scalarRaw)) {
    if (hasAnyPath) {
      return rec;
    }
    const cleaned = copyOmittingKeys(rec, RESTORE_ALL_PATH_SET, true);
    defineRecordProp(cleaned, "sourcePath", scalarRaw);
    return cleaned;
  }
  if (hasAnyPath) {
    return hasRecordPathConflict(rec, scalarRaw) ? INVALID_ADMIN_INPUT : rec;
  }
  const cleaned = copyOmittingKeys(rec, RESTORE_ALL_PATH_SET, false);
  defineRecordProp(cleaned, "sourcePath", scalarRaw);
  return cleaned;
};

const extractRecordScalarRestoreCandidate = (
  rec: Record<string, unknown>,
  scalarRaw: unknown,
): Record<string, unknown> | symbol => {
  const scalar = unwrapAdminScalarItem(scalarRaw);
  const hasAnyPathKey = RESTORE_ALL_PATH_KEYS_TWOARG.some(
    (k) => Object.hasOwn(rec, k) && rec[k] !== undefined && rec[k] !== null,
  );
  const hasPopulatedPath = RESTORE_ALL_PATH_KEYS_TWOARG.some((k) => {
    const v = rec[k];
    return v !== undefined && v !== null && !isUnquotedBlankAdminString(v);
  });
  if (!hasPopulatedPath) {
    if (hasAnyPathKey) {
      return INVALID_ADMIN_INPUT;
    }
    if (typeof scalar === "string") {
      const cleaned = copyOmittingKeys(rec, RESTORE_ALL_PATH_SET, true);
      defineRecordProp(cleaned, "sourcePath", scalarRaw);
      return cleaned;
    }
    return INVALID_ADMIN_INPUT;
  }

  const posBool = coerceOptimizeBoolean(scalar);
  const hasBoolOpt =
    (rec["allowTriggers"] !== undefined && rec["allowTriggers"] !== null) ||
    (rec["allow_triggers"] !== undefined && rec["allow_triggers"] !== null);
  if (!hasBoolOpt) {
    const cleaned = copyOmittingKeys(rec, RESTORE_BOOL_SET, false);
    defineRecordProp(cleaned, "allowTriggers", scalarRaw);
    return cleaned;
  }
  if (typeof posBool !== "boolean" || hasRecordBoolConflict(rec, posBool)) {
    return INVALID_ADMIN_INPUT;
  }
  return rec;
};

/** Extract and conflict-check 2-element Code Mode container inputs for `sqlite_restore`. */
export const extractTwoArgRestoreCandidate = (
  listVal: readonly unknown[],
): Record<string, unknown> | symbol => {
  const first = classifyContainerItem(listVal[0]);
  const second = classifyContainerItem(listVal[1]);
  if (first.kind === "invalid" || second.kind === "invalid") {
    return INVALID_ADMIN_INPUT;
  }

  if (first.kind === "scalar" && second.kind === "scalar") {
    const firstIsBool = typeof coerceOptimizeBoolean(first.value) === "boolean";
    const secondIsBool =
      typeof coerceOptimizeBoolean(second.value) === "boolean";
    if (firstIsBool && secondIsBool) {
      return INVALID_ADMIN_INPUT;
    }
    const secondUnwrapped = unwrapAdminScalarItem(second.value);
    if (firstIsBool && typeof secondUnwrapped === "string") {
      return { sourcePath: second.value, allowTriggers: first.value };
    }
    return { sourcePath: first.value, allowTriggers: second.value };
  }

  if (first.kind === "scalar" && second.kind === "record") {
    return extractScalarRecordRestoreCandidate(first.value, second.value);
  }

  if (first.kind === "record" && second.kind === "scalar") {
    return extractRecordScalarRestoreCandidate(first.value, second.value);
  }

  return INVALID_ADMIN_INPUT;
};
