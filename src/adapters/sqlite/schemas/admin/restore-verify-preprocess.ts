/**
 * Dual-Schema Input Preprocessing & Normalization for Restore and Verify Backup Tools
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions while handler validation schemas
 * preserve full flexibility and reject non-plain objects cleanly.
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  deduplicateMatchingAliasesByNormalizer,
  moveCodeModeAliases,
  omitNullishKnownAdminKeys,
} from "./backup-analyze-conflict-helpers.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminPathQuotes,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import { coerceOptimizeBoolean } from "./integrity-optimize-preprocess.js";
import {
  classifyContainerItem,
  extractTwoArgRestoreCandidate,
} from "./restore-verify-twoarg-helpers.js";

export const RESTORE_PATH_ALIASES = [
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

const RESTORE_ALL_PATH_KEYS = ["sourcePath", ...RESTORE_PATH_ALIASES] as const;

const RESTORE_ALIAS_MAP: Record<string, string> = {
  ...Object.fromEntries(RESTORE_PATH_ALIASES.map((k) => [k, "sourcePath"])),
  allow_triggers: "allowTriggers",
};

export const VERIFY_PATH_ALIASES = [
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
] as const;

const VERIFY_ALL_PATH_KEYS = ["backupPath", ...VERIFY_PATH_ALIASES] as const;

const VERIFY_ALIAS_MAP: Record<string, string> = Object.fromEntries(
  VERIFY_PATH_ALIASES.map((k) => [k, "backupPath"]),
);

export const restorePathField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Source path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
  "Invalid source path: expected a non-empty string",
);

export const verifyPathField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Backup path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
  "Invalid backup path: expected a non-empty string",
);

const coerceRestoreBooleanValue = (rawVal: unknown): unknown => {
  const coerced = coerceOptimizeBoolean(rawVal);
  if (typeof coerced === "object" && coerced !== null) {
    return INVALID_ADMIN_INPUT;
  }
  return coerced;
};

/** Boolean field for `sqlite_restore` handler validation: defaults null/undefined to `false`, rejects blank strings and non-booleans. */
export const RestoreAllowTriggersField = buildValidatedPreprocessSchema(
  coerceRestoreBooleanValue,
  INVALID_ADMIN_INPUT,
  z.boolean().optional().default(false),
  "Invalid boolean value: expected a boolean",
)
  .default(false)
  .describe(
    "If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted.",
  );

/** Optional `allow_triggers` field for Code Mode conflict validation on `sqlite_restore`. */
export const OptionalRestoreAllowTriggersField = buildValidatedPreprocessSchema(
  coerceRestoreBooleanValue,
  INVALID_ADMIN_INPUT,
  z.boolean().optional(),
  "Invalid boolean value: expected a boolean",
).optional();

const extractPathToolCandidate = (
  rawVal: unknown,
  primaryKey: "sourcePath" | "backupPath",
  allowBooleanPair: boolean,
): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
  }
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
    if (listVal.length === 1) {
      const item = classifyContainerItem(listVal[0]);
      if (item.kind === "invalid") {
        return INVALID_ADMIN_INPUT;
      }
      return item.kind === "record" ? item.value : { [primaryKey]: item.value };
    }
    if (allowBooleanPair && listVal.length === 2) {
      return extractTwoArgRestoreCandidate(listVal);
    }
    return INVALID_ADMIN_INPUT;
  }
  if (isPlainZeroArgObject(rawVal)) {
    return copySafePlainRecord(rawVal);
  }
  return INVALID_ADMIN_INPUT;
};

const deduplicateMatchingAllowTriggers = (
  obj: Record<string, unknown>,
): void => {
  const canon = coerceOptimizeBoolean(obj["allowTriggers"]);
  const snake = coerceOptimizeBoolean(obj["allow_triggers"]);
  if (
    typeof canon === "boolean" &&
    typeof snake === "boolean" &&
    canon === snake
  ) {
    Reflect.deleteProperty(obj, "allow_triggers");
  }
};

const normalizePathCandidate = (
  candidate: Record<string, unknown>,
  primaryKey: "sourcePath" | "backupPath",
  pathAliases: readonly string[],
  allPathKeys: readonly string[],
  aliasMap: Record<string, string>,
  hasAllowTriggers: boolean,
): unknown => {
  const knownKeys = hasAllowTriggers
    ? [...allPathKeys, "allowTriggers", "allow_triggers"]
    : allPathKeys;
  const withoutNullish = omitNullishKnownAdminKeys(candidate, knownKeys);
  const pre = stripBlankAliasGroups(withoutNullish, [allPathKeys]);
  if (!isRecord(pre)) {
    return pre;
  }

  const resolved = moveCodeModeAliases(pre, aliasMap);
  if (isRecord(resolved)) {
    deduplicateMatchingAliasesByNormalizer(
      resolved,
      primaryKey,
      pathAliases,
      unwrapAdminPathQuotes,
    );
    if (hasAllowTriggers) {
      deduplicateMatchingAllowTriggers(resolved);
    }
  }
  return resolved;
};

/** Reject non-blank path aliases whose value differs from the resolved canonical path. */
export const rejectConflictingPathAliases = (
  data: unknown,
  ctx: z.RefinementCtx,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  if (!isRecord(data)) {
    return;
  }
  const canonicalVal = data[canonicalKey];
  if (typeof canonicalVal !== "string") {
    return;
  }
  for (const alias of aliasKeys) {
    const aliasVal = data[alias];
    if (typeof aliasVal === "string" && aliasVal !== canonicalVal) {
      ctx.addIssue({
        code: "custom",
        path: [alias],
        message: `Conflicting ${alias} and ${canonicalKey} values: specify only one path or ensure aliases match`,
      });
    }
  }
};

/** Reject conflicting `allow_triggers` and `allowTriggers` boolean values on `sqlite_restore`. */
export const rejectConflictingAllowTriggers = (
  data: unknown,
  ctx: z.RefinementCtx,
): void => {
  if (!isRecord(data)) {
    return;
  }
  const canon = data["allowTriggers"];
  const snake = data["allow_triggers"];
  if (
    typeof canon === "boolean" &&
    typeof snake === "boolean" &&
    snake !== canon
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["allow_triggers"],
      message:
        "Conflicting allow_triggers and allowTriggers values: specify only one allowTriggers or ensure aliases match",
    });
  }
};

/** Preprocess handler input for `sqlite_restore`: unwrap containers, reject non-plain objects, resolve aliases. */
export const preprocessRestoreInput = (rawVal: unknown): unknown => {
  const candidate = extractPathToolCandidate(rawVal, "sourcePath", true);
  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }
  return normalizePathCandidate(
    candidate,
    "sourcePath",
    RESTORE_PATH_ALIASES,
    RESTORE_ALL_PATH_KEYS,
    RESTORE_ALIAS_MAP,
    true,
  );
};

/** Preprocess handler input for `sqlite_verify_backup`: unwrap containers, reject non-plain objects, resolve aliases. */
export const preprocessVerifyBackupInput = (rawVal: unknown): unknown => {
  const candidate = extractPathToolCandidate(rawVal, "backupPath", false);
  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }
  return normalizePathCandidate(
    candidate,
    "backupPath",
    VERIFY_PATH_ALIASES,
    VERIFY_ALL_PATH_KEYS,
    VERIFY_ALIAS_MAP,
    false,
  );
};
