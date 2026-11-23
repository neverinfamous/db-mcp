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
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  stripNullAliasFields,
  unwrapAdminPathQuotes,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import { coerceOptimizeBoolean } from "./integrity-optimize-preprocess.js";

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

/** Boolean field for `sqlite_restore` handler validation: defaults null/undefined to `false`, rejects blank strings and non-booleans. */
export const RestoreAllowTriggersField = buildValidatedPreprocessSchema(
  (rawVal) => {
    const coerced = coerceOptimizeBoolean(rawVal);
    if (typeof coerced === "object" && coerced !== null) {
      return INVALID_ADMIN_INPUT;
    }
    return coerced;
  },
  INVALID_ADMIN_INPUT,
  z.boolean().optional().default(false),
  "Invalid boolean value: expected a boolean",
)
  .default(false)
  .describe(
    "If true, allows triggers in the backup file to be restored. This is a security risk if the backup file is untrusted.",
  );

type PairItemClassification =
  | { kind: "scalar"; value: unknown }
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "invalid" };

const classifyContainerItem = (item: unknown): PairItemClassification => {
  if (typeof item !== "object" || item === null) {
    return { kind: "scalar", value: item };
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    return hasExtraContainerProperties(item, isUnknownArray(item))
      ? { kind: "invalid" }
      : { kind: "scalar", value: item };
  }
  if (isPlainZeroArgObject(item)) {
    const copied = copySafePlainRecord(item);
    return typeof copied === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: copied };
  }
  return { kind: "invalid" };
};

const extractTwoArgRestoreCandidate = (
  listVal: readonly unknown[],
): Record<string, unknown> | symbol => {
  const first = classifyContainerItem(listVal[0]);
  const second = classifyContainerItem(listVal[1]);
  if (first.kind === "invalid" || second.kind === "invalid") {
    return INVALID_ADMIN_INPUT;
  }

  if (first.kind === "scalar" && second.kind === "scalar") {
    if (
      typeof coerceOptimizeBoolean(first.value) === "boolean" &&
      typeof second.value === "string"
    ) {
      return { sourcePath: second.value, allowTriggers: first.value };
    }
    return { sourcePath: first.value, allowTriggers: second.value };
  }

  if (first.kind === "scalar" && second.kind === "record") {
    return { sourcePath: first.value, ...second.value };
  }

  if (first.kind === "record" && second.kind === "scalar") {
    const hasPath = RESTORE_ALL_PATH_KEYS.some(
      (k) => first.value[k] !== undefined && first.value[k] !== null,
    );
    if (!hasPath && typeof second.value === "string") {
      return { ...first.value, sourcePath: second.value };
    }
    if (
      hasPath &&
      first.value["allowTriggers"] === undefined &&
      first.value["allow_triggers"] === undefined
    ) {
      return { ...first.value, allowTriggers: second.value };
    }
    return INVALID_ADMIN_INPUT;
  }

  return INVALID_ADMIN_INPUT;
};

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

const normalizePathCandidate = (
  candidate: Record<string, unknown>,
  primaryKey: "sourcePath" | "backupPath",
  pathAliases: readonly string[],
  allPathKeys: readonly string[],
  aliasMap: Record<string, string>,
  hasAllowTriggers: boolean,
): unknown => {
  if (
    (candidate[primaryKey] === null || candidate[primaryKey] === undefined) &&
    pathAliases.some((k) => candidate[k] !== null && candidate[k] !== undefined)
  ) {
    Reflect.deleteProperty(candidate, primaryKey);
  }

  if (hasAllowTriggers) {
    if (
      (candidate["allowTriggers"] === null ||
        candidate["allowTriggers"] === undefined) &&
      candidate["allow_triggers"] !== null &&
      candidate["allow_triggers"] !== undefined
    ) {
      Reflect.deleteProperty(candidate, "allowTriggers");
    }
    if (
      candidate["allow_triggers"] === null ||
      candidate["allow_triggers"] === undefined
    ) {
      Reflect.deleteProperty(candidate, "allow_triggers");
    }
  }

  const withoutBlankAliases = stripBlankAliasGroups(candidate, [allPathKeys]);
  if (!isRecord(withoutBlankAliases)) {
    return withoutBlankAliases;
  }

  const resolved = resolveAliasesMoved(withoutBlankAliases, aliasMap);
  const cleaned = stripNullAliasFields(resolved, pathAliases, primaryKey);
  if (isRecord(cleaned)) {
    const canon = unwrapAdminPathQuotes(cleaned[primaryKey]);
    if (typeof canon === "string" && canon.length > 0) {
      for (const k of pathAliases) {
        const aliasVal = unwrapAdminPathQuotes(cleaned[k]);
        if (typeof aliasVal === "string" && aliasVal === canon) {
          Reflect.deleteProperty(cleaned, k);
        }
      }
    }
  }
  return cleaned;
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
