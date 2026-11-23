/**
 * Shared Normalization, Container-Hygiene & Option-Merging Helpers
 * for Code Mode `admin.restore` and `admin.verifyBackup`
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  defineProp,
  isBlankLiteral,
  isDirtyContainerOrSparse,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  unwrapCleanArg,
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

/** True when targeting Code Mode `admin.restore` or its `admin.load` / `admin.restoreBackup` aliases. */
export function isAdminRestoreMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "restore" ||
    methodName === "restoreBackup" ||
    scopedKey === "admin.restore" ||
    scopedKey === "admin.load" ||
    scopedKey === "admin.restoreBackup" ||
    (methodName === "load" &&
      (scopedKey === "admin.load" || scopedKey === undefined))
  );
}

/** True when targeting Code Mode `admin.verifyBackup` or its `admin.verify` / `admin.checkBackup` aliases. */
export function isAdminVerifyBackupMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "verifyBackup" ||
    methodName === "verify" ||
    methodName === "checkBackup" ||
    scopedKey === "admin.verifyBackup" ||
    scopedKey === "admin.verify" ||
    scopedKey === "admin.checkBackup"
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
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (key === camelKey) {
      defineProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const existing = normalized[camelKey];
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

const isDirtyOrNonPlainObjectArg = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isSetObj(val) || isMapObj(val)) {
    return isDirtyContainerOrSparse(val);
  }
  return !isPlainArgRecord(val);
};

const mergeRestoreVerifyOptionRecords = (
  records: readonly Record<string, unknown>[],
  pathKeys: ReadonlySet<string>,
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeRestoreVerifyObjectArg(rec, pathKeys);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (!(k in merged) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (
        v !== null &&
        !(pathKeys.has(k) && isBlankLiteral(v)) &&
        !Object.is(merged[k], v)
      ) {
        if (pathKeys.has(k) && isBlankLiteral(merged[k])) {
          defineProp(merged, k, v);
        } else {
          throw new ValidationError(
            `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
          );
        }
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
    if (isDirtyOrNonPlainObjectArg(raw)) {
      return { earlyReturn: { [primaryKey]: raw } };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainObjectArg(item)) {
      return { earlyReturn: { [primaryKey]: item } };
    }
  }

  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return { earlyReturn: {} };
  }

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of definedArgs) {
    if (isPlainArgRecord(item)) {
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

/** Normalize a single-argument container or scalar for `admin.restore` / `admin.verifyBackup`. */
export const normalizeRestoreVerifySingleContainerOrScalar = (
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  onRestoreArray: (items: readonly unknown[]) => Record<string, unknown>,
): unknown => {
  const isRestore = isAdminRestoreMethod(methodName, scopedKey);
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
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { [primaryKey]: arg };
    }
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      return arg[0] === undefined
        ? {}
        : normalizeRestoreVerifySingleContainerOrScalar(
            arg[0],
            methodName,
            scopedKey,
            onRestoreArray,
          );
    }
    return isRestore ? onRestoreArray(arg) : { [primaryKey]: arg };
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { [primaryKey]: arg };
    }
    const items = Array.from(arg);
    if (items.length === 0) return {};
    if (items.length === 1) {
      return items[0] === undefined
        ? {}
        : normalizeRestoreVerifySingleContainerOrScalar(
            items[0],
            methodName,
            scopedKey,
            onRestoreArray,
          );
    }
    return isRestore ? onRestoreArray(items) : { [primaryKey]: items };
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizeRestoreVerifyObjectArg(plainMap, pathKeys);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizeRestoreVerifyObjectArg(arg, pathKeys)
      : arg;
  }
  return arg;
};
