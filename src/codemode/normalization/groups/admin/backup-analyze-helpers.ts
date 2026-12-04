/**
 * Code Mode Single-Arg, Multi-Arg, Container & Snake-Case Helpers
 * for `admin.backup` and `admin.analyze`.
 */

import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_KEYS,
  BACKUP_ALL_KEYS,
} from "../../../../adapters/sqlite/schemas/admin/backup-analyze-conflict-helpers.js";
import {
  ANALYZE_ALL_KEYS_SET,
  BACKUP_ALL_KEYS_SET,
  cleanAnalyzeSchemaToken,
  isCleanStringKeyMap,
  isDirtyOrNonPlainBackupAnalyzeArg,
  isMapContainer,
  isSetContainer,
  mapContainerToPlainRecord,
  mergeBackupAnalyzeOptionRecords,
  normalizeBackupAnalyzeObjectRecord,
} from "../../../../adapters/sqlite/schemas/admin/backup-analyze-container.js";
import {
  resolveAnalyzePositionalsAndOptions,
  resolveBackupPositionalsAndOptions,
} from "../../../../adapters/sqlite/schemas/admin/backup-analyze-positional.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

const PRESERVE_SNAKE_CONFLICT_METHODS = new Set([
  "reindex",
  "wal",
  "backup",
  "integrityCheck",
  "check",
  "optimize",
]);

const PRESERVE_CORE_SNAKE_CONFLICT_METHODS = new Set([
  "disableVersioning",
  "checkVersion",
]);

/** True when a single-object Code Mode call should preserve conflicting snake_case keys rather than silently overwriting camelCase siblings. */
export function isPreserveSnakeConflictMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  const isAdminScope =
    (groupName === undefined || groupName === "admin") &&
    (scopedKey === undefined || scopedKey.startsWith("admin."));
  if (
    isAdminScope &&
    (PRESERVE_SNAKE_CONFLICT_METHODS.has(methodName) ||
      scopedKey === "admin.reindex" ||
      scopedKey === "admin.wal" ||
      scopedKey === "admin.backup" ||
      scopedKey === "admin.integrityCheck" ||
      scopedKey === "admin.check" ||
      scopedKey === "admin.optimize")
  ) {
    return true;
  }
  const isCoreScope =
    (groupName === undefined || groupName === "core") &&
    (scopedKey === undefined || scopedKey.startsWith("core."));
  if (
    isCoreScope &&
    (PRESERVE_CORE_SNAKE_CONFLICT_METHODS.has(methodName) ||
      scopedKey === "core.disableVersioning" ||
      scopedKey === "core.checkVersion")
  ) {
    return true;
  }
  return isAdminAnalyzeMethod(methodName, scopedKey, groupName);
}

/** True when targeting `admin.backup` (never another group). */
export function isAdminBackupMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.backup") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "backup";
}

/** True when targeting `admin.analyze` (excluding `geo.analyze` or any non-admin group). */
export function isAdminAnalyzeMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.analyze") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "analyze";
}

const unwrapNonNullishSingleSlot = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) {
    return arg;
  }
  if (Array.isArray(arg)) {
    if (arg.length !== 1) return arg;
    const inner: unknown = arg[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetContainer(inner)
    ) {
      return arg;
    }
    return isMapContainer(inner) && isCleanStringKeyMap(inner)
      ? mapContainerToPlainRecord(inner)
      : inner;
  }
  if (isSetContainer(arg)) {
    const items = Array.from(arg);
    if (items.length !== 1) return arg;
    const inner: unknown = items[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetContainer(inner)
    ) {
      return arg;
    }
    return isMapContainer(inner) && isCleanStringKeyMap(inner)
      ? mapContainerToPlainRecord(inner)
      : inner;
  }
  if (isMapContainer(arg) && isCleanStringKeyMap(arg)) {
    return mapContainerToPlainRecord(arg);
  }
  return arg;
};

const hasPopulatedKey = (
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean => {
  for (const k of keys) {
    const v = opts[k];
    if (v !== undefined && v !== null) {
      if (typeof v !== "string" || v.trim() !== "") {
        return true;
      }
    }
  }
  return false;
};

const normalizeSingleSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  mode: "backup" | "analyze",
): unknown => {
  const fallbackKey = mode === "backup" ? "targetPath" : "table";
  if (items.length === 0) {
    return {};
  }
  if (items.some((x) => x === null || x === undefined)) {
    return { [fallbackKey]: rawContainer };
  }
  if (items.length === 1) {
    const inner = items[0];
    if (Array.isArray(inner) || isSetContainer(inner)) {
      return { [fallbackKey]: rawContainer };
    }
    return normalizeSingleBackupAnalyzeInput(inner, mode);
  }
  return normalizeMultiBackupAnalyzeArgs(items, mode);
};

const normalizeSingleBackupAnalyzeInput = (
  arg: unknown,
  mode: "backup" | "analyze",
): unknown => {
  const fallbackKey = mode === "backup" ? "targetPath" : "table";
  const allKeysSet =
    mode === "backup" ? BACKUP_ALL_KEYS_SET : ANALYZE_ALL_KEYS_SET;

  if (arg === undefined) return undefined;
  if (arg === null) return { [fallbackKey]: null };
  if (
    typeof arg === "symbol" ||
    typeof arg === "function" ||
    typeof arg === "bigint"
  ) {
    return arg;
  }
  if (typeof arg === "string") {
    if (
      mode === "analyze" &&
      ["main", "temp"].includes(cleanAnalyzeSchemaToken(arg).toLowerCase())
    ) {
      return { schema: arg };
    }
    return { [fallbackKey]: arg };
  }
  if (typeof arg === "number" || typeof arg === "boolean") {
    return { [fallbackKey]: arg };
  }
  if (Array.isArray(arg)) {
    if (isDirtyOrNonPlainBackupAnalyzeArg(arg)) {
      return { [fallbackKey]: arg };
    }
    return normalizeSingleSequence(arg, arg, mode);
  }
  if (isSetContainer(arg)) {
    if (isDirtyOrNonPlainBackupAnalyzeArg(arg)) {
      return { [fallbackKey]: arg };
    }
    return normalizeSingleSequence(Array.from(arg), arg, mode);
  }
  if (isMapContainer(arg)) {
    if (isDirtyOrNonPlainBackupAnalyzeArg(arg)) {
      return arg;
    }
    return normalizeBackupAnalyzeObjectRecord(
      mapContainerToPlainRecord(arg),
      allKeysSet,
    );
  }
  if (typeof arg === "object") {
    if (isDirtyOrNonPlainBackupAnalyzeArg(arg) || !isRecord(arg)) {
      return arg;
    }
    return normalizeBackupAnalyzeObjectRecord(arg, allKeysSet);
  }
  return arg;
};

const normalizeMultiBackupAnalyzeArgs = (
  rawArgs: readonly unknown[],
  mode: "backup" | "analyze",
): Record<string, unknown> => {
  const fallbackKey = mode === "backup" ? "targetPath" : "table";
  const allKeysSet =
    mode === "backup" ? BACKUP_ALL_KEYS_SET : ANALYZE_ALL_KEYS_SET;
  const groups =
    mode === "backup" ? [BACKUP_ALL_KEYS] : [ADMIN_TBL_KEYS, ADMIN_SCH_KEYS];

  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainBackupAnalyzeArg(raw)) {
      return { [fallbackKey]: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapNonNullishSingleSlot);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainBackupAnalyzeArg(item)) {
      return { [fallbackKey]: item };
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
    return {};
  }

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of trimmed) {
    if (isPlainZeroArgObject(item) && isRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }

  const merged = mergeBackupAnalyzeOptionRecords(records, allKeysSet, groups);
  if (!merged.ok) {
    throw new ValidationError(merged.error);
  }

  const effectivePositionals =
    records.length > 0 && hasPopulatedKey(merged.record, allKeysSet)
      ? positionals.filter((p) => p !== undefined && p !== null)
      : positionals;

  const resolved =
    mode === "backup"
      ? resolveBackupPositionalsAndOptions(effectivePositionals, merged.record)
      : resolveAnalyzePositionalsAndOptions(
          effectivePositionals,
          merged.record,
        );
  if (!resolved.ok) {
    throw new ValidationError(resolved.error);
  }
  return resolved.record;
};

/**
 * Normalize single-argument Code Mode `admin.backup` calls while preserving
 * dirty/sparse/nullish containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminBackupSingleArg(arg: unknown): unknown {
  return normalizeSingleBackupAnalyzeInput(arg, "backup");
}

/**
 * Normalize single-argument Code Mode `admin.analyze` calls while preserving
 * dirty/sparse/nullish containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminAnalyzeSingleArg(arg: unknown): unknown {
  return normalizeSingleBackupAnalyzeInput(arg, "analyze");
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.backup(...)` calls while
 * rejecting conflicting positional paths, positional+options overrides, and snake_case collisions.
 */
export function normalizeAdminBackupArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiBackupAnalyzeArgs(rawArgs, "backup");
}

/**
 * Normalize multi-argument or array-wrapped Code Mode `sqlite.admin.analyze(...)` calls
 * while rejecting conflicting positional+options overrides and snake_case collisions.
 */
export function normalizeAdminAnalyzeArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiBackupAnalyzeArgs(rawArgs, "analyze");
}
