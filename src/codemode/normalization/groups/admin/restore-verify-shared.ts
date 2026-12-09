/**
 * Shared Normalization, Container-Hygiene & Option-Merging Helpers
 * for Code Mode `admin.restore` and `admin.verifyBackup`
 */

import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  isDirtyAdminArgStrict,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  coerceOptimizeBoolCmp,
  defineProp,
  isBlankLiteral,
  isDirtyMap,
  isMapObj,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";

export const RESTORE_PATH_KEYS = new Set<string>([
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
]);

export const VERIFY_PATH_KEYS = new Set<string>([
  "backupPath",
  "backup_path",
  "sourcePath",
  "source_path",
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
  "backup",
]);

export const RESTORE_BOOL_KEYS = ["allowTriggers", "allow_triggers"] as const;

export const stripOuterQuotesAndTrim = (val: string): string => {
  const t = val.trim();
  const q = t.slice(0, 1);
  if (
    t.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    t.endsWith(q) &&
    !t.slice(1, -1).includes(q)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

/** True when targeting Code Mode `admin.restore` or its `admin.load` / `admin.restoreBackup` aliases (never another group). */
export function isAdminRestoreMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (
    scopedKey === "admin.restore" ||
    scopedKey === "admin.load" ||
    scopedKey === "admin.restoreBackup"
  ) {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return (
    methodName === "restore" ||
    methodName === "restoreBackup" ||
    methodName === "load"
  );
}

/** True when targeting Code Mode `admin.verifyBackup` or its `admin.verify` / `admin.checkBackup` aliases (never another group). */
export function isAdminVerifyBackupMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (
    scopedKey === "admin.verifyBackup" ||
    scopedKey === "admin.verify" ||
    scopedKey === "admin.checkBackup"
  ) {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return (
    methodName === "verifyBackup" ||
    methodName === "verify" ||
    methodName === "checkBackup"
  );
}

/**
 * Normalize an options object for `admin.restore` or `admin.verifyBackup` in
 * key-order-independent fashion, preserving conflicting `snake_case` values
 * (including quoted-empty paths and blank boolean overrides) while folding
 * nullish/unquoted-blank `snake_case` fallbacks.
 */
export function normalizeRestoreVerifyObjectArg(
  arg: Record<string, unknown>,
  pathKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];

  for (const [key, value] of Object.entries(arg)) {
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(key)) {
      continue;
    }
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey) {
      defineProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const existing = Object.hasOwn(normalized, camelKey)
      ? normalized[camelKey]
      : undefined;
    const isPath = pathKeys.has(camelKey);
    const isSkippable =
      value === undefined ||
      value === null ||
      (isPath && isBlankLiteral(value));
    const existingSkippable =
      existing === undefined ||
      existing === null ||
      (isPath && isBlankLiteral(existing));

    if (existingSkippable && !isSkippable) {
      defineProp(normalized, camelKey, value);
    } else if (existing === undefined) {
      defineProp(normalized, camelKey, value);
    } else if (!isSkippable && !Object.is(existing, value)) {
      defineProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

const pruneWithinRecordBlankPathAliases = (
  rec: Record<string, unknown>,
  pathKeys: ReadonlySet<string>,
): void => {
  let hasNonBlank = false;
  for (const k of pathKeys) {
    if (!Object.hasOwn(rec, k)) continue;
    const v = rec[k];
    if (typeof v === "string" && v.trim() !== "") {
      hasNonBlank = true;
      break;
    }
  }
  if (!hasNonBlank) return;
  for (const k of pathKeys) {
    if (!Object.hasOwn(rec, k)) continue;
    const v = rec[k];
    if (v === null || v === undefined || isBlankLiteral(v)) {
      Reflect.deleteProperty(rec, k);
    }
  }
};

const valuesEqualForRestoreVerifyKey = (
  key: string,
  a: unknown,
  b: unknown,
  pathKeys: ReadonlySet<string>,
): boolean => {
  if (Object.is(a, b)) {
    return true;
  }
  if (pathKeys.has(key)) {
    if (typeof a !== "string" || typeof b !== "string") {
      return false;
    }
    const na = stripOuterQuotesAndTrim(a);
    const nb = stripOuterQuotesAndTrim(b);
    return na !== "" && nb !== "" && na === nb;
  }
  if (key === "allowTriggers" || key === "allow_triggers") {
    const ba = coerceOptimizeBoolCmp(a);
    const bb = coerceOptimizeBoolCmp(b);
    return typeof ba === "boolean" && typeof bb === "boolean" && ba === bb;
  }
  return false;
};

const hasPopulatedPathInRecord = (
  rec: Record<string, unknown>,
  pathKeys: ReadonlySet<string>,
): boolean => {
  for (const k of pathKeys) {
    if (!Object.hasOwn(rec, k)) continue;
    const v = rec[k];
    if (v !== undefined && v !== null && !isBlankLiteral(v)) {
      return true;
    }
  }
  return false;
};

const mergeRestoreVerifyOptionRecords = (
  records: readonly Record<string, unknown>[],
  pathKeys: ReadonlySet<string>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeRestoreVerifyObjectArg(rec, pathKeys);
    pruneWithinRecordBlankPathAliases(normalized, pathKeys);
    const mergedHasPath = hasPopulatedPathInRecord(merged, pathKeys);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (mergedHasPath && pathKeys.has(k) && v !== null && isBlankLiteral(v)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
      if (!Object.hasOwn(merged, k) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v !== null && !valuesEqualForRestoreVerifyKey(k, merged[k], v, pathKeys)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }
  return merged;
};

/** Validate containers/non-plain objects and split multi-arg inputs into records and positionals. */
export const validateAndBuildPositionalOptions = (
  rawArgs: readonly unknown[],
  primaryKey: "sourcePath" | "backupPath",
  pathKeys: ReadonlySet<string>,
):
  | { earlyReturn: Record<string, unknown> }
  | {
      mergedOpts: Record<string, unknown>;
      positionals: unknown[];
    } => {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { earlyReturn: { [primaryKey]: raw } };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanSlotStrict);
  for (const item of unwrapped) {
    if (isDirtyAdminArgStrict(item)) {
      return { earlyReturn: { [primaryKey]: item } };
    }
  }

  const trimmed = [...unwrapped];
  while (
    trimmed.length > 0 &&
    (trimmed[trimmed.length - 1] === undefined ||
      trimmed[trimmed.length - 1] === null)
  ) {
    trimmed.pop();
  }
  if (trimmed.length === 0) {
    return { earlyReturn: {} };
  }

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of trimmed) {
    if (
      isPlainZeroArgObject(item) &&
      isRecord(item) &&
      !hasForbiddenAdminOwnKeys(item) &&
      !hasDirtyAdminValue(item, new WeakSet(), true, true)
    ) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }

  const mergedOpts = mergeRestoreVerifyOptionRecords(records, pathKeys);
  return { mergedOpts, positionals };
};

/** Reject conflicting path values between positional arg and options object aliases. */
export const assertPathOptionsMatch = (
  posPath: string,
  mergedOpts: Record<string, unknown>,
  pathKeys: ReadonlySet<string>,
  canonicalKey: "sourcePath" | "backupPath",
): void => {
  const normPos = stripOuterQuotesAndTrim(posPath);
  for (const [optKey, optVal] of Object.entries(mergedOpts)) {
    if (!pathKeys.has(optKey) || optVal === undefined || optVal === null) {
      continue;
    }
    if (
      typeof optVal !== "string" ||
      normPos === "" ||
      stripOuterQuotesAndTrim(optVal) !== normPos
    ) {
      throw new ValidationError(
        `Conflicting positional and options '${canonicalKey}' values: specify only one ${canonicalKey} or ensure they match`,
      );
    }
  }
};

const normalizeSingleRestoreVerifySequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  methodName: string,
  scopedKey: string | undefined,
  onRestoreArray: (items: readonly unknown[]) => Record<string, unknown>,
  groupName?: string,
): unknown => {
  const isRestore = isAdminRestoreMethod(methodName, scopedKey, groupName);
  const primaryKey = isRestore ? "sourcePath" : "backupPath";
  if (items.length === 0) return {};
  if (
    items.some(
      (x) =>
        x === undefined ||
        x === null ||
        Array.isArray(x) ||
        isSetObj(x),
    )
  ) {
    return { [primaryKey]: rawContainer };
  }
  if (items.length === 1) {
    return normalizeRestoreVerifySingleContainerOrScalar(
      items[0],
      methodName,
      scopedKey,
      onRestoreArray,
      groupName,
    );
  }
  return isRestore ? onRestoreArray(items) : { [primaryKey]: rawContainer };
};

/** Normalize a single-argument container or scalar for `admin.restore` / `admin.verifyBackup`. */
export const normalizeRestoreVerifySingleContainerOrScalar = (
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  onRestoreArray: (items: readonly unknown[]) => Record<string, unknown>,
  groupName?: string,
): unknown => {
  const isRestore = isAdminRestoreMethod(methodName, scopedKey, groupName);
  const primaryKey = isRestore ? "sourcePath" : "backupPath";
  const pathKeys = isRestore ? RESTORE_PATH_KEYS : VERIFY_PATH_KEYS;

  if (arg === undefined) return undefined;
  if (arg === null) return { [primaryKey]: null };
  if (isDisallowedAdminPrimitive(arg)) return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { [primaryKey]: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, isRestore)
    ) {
      return { [primaryKey]: arg };
    }
    return normalizeSingleRestoreVerifySequence(
      arg,
      arg,
      methodName,
      scopedKey,
      onRestoreArray,
      groupName,
    );
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, isRestore)
    ) {
      return { [primaryKey]: arg };
    }
    return normalizeSingleRestoreVerifySequence(
      Array.from(arg),
      arg,
      methodName,
      scopedKey,
      onRestoreArray,
      groupName,
    );
  }
  if (isMapObj(arg)) {
    if (
      isDirtyMap(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, isRestore)
    ) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizeRestoreVerifyObjectArg(plainMap, pathKeys);
  }
  if (typeof arg === "object") {
    return isPlainZeroArgObject(arg) &&
      isRecord(arg) &&
      !hasForbiddenAdminOwnKeys(arg) &&
      !hasDirtyAdminValue(arg, new WeakSet(), true, isRestore)
      ? normalizeRestoreVerifyObjectArg(arg, pathKeys)
      : arg;
  }
  return arg;
};
