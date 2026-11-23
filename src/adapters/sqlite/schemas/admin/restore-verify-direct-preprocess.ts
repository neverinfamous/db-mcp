/**
 * Direct MCP Input Preprocessing & Field Schemas for Restore and Verify Backup Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, boolean string/numeric coercions,
 * or undocumented snake_case aliases, while preserving documented optional
 * `null` -> `undefined` semantics and documented registration aliases.
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  omitNullishDocumentedKeys,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
} from "./backup-analyze-preprocess.js";

const RESTORE_DIRECT_ALIAS_MAP: Record<string, string> = {
  backupPath: "sourcePath",
  targetPath: "sourcePath",
  outputPath: "sourcePath",
  filePath: "sourcePath",
  filepath: "sourcePath",
  path: "sourcePath",
  file: "sourcePath",
  source: "sourcePath",
  from: "sourcePath",
  backup: "sourcePath",
};

const RESTORE_DIRECT_ALIAS_KEYS = Object.keys(RESTORE_DIRECT_ALIAS_MAP);
const RESTORE_DIRECT_KEYS = [
  "sourcePath",
  ...RESTORE_DIRECT_ALIAS_KEYS,
  "allowTriggers",
] as const;

const VERIFY_DIRECT_ALIAS_MAP: Record<string, string> = {
  sourcePath: "backupPath",
  targetPath: "backupPath",
  outputPath: "backupPath",
  filePath: "backupPath",
  filepath: "backupPath",
  path: "backupPath",
  file: "backupPath",
  source: "backupPath",
  backup: "backupPath",
};

const VERIFY_DIRECT_ALIAS_KEYS = Object.keys(VERIFY_DIRECT_ALIAS_MAP);
const VERIFY_DIRECT_KEYS = [
  "backupPath",
  ...VERIFY_DIRECT_ALIAS_KEYS,
] as const;

/** Direct MCP source path field for `sqlite_restore` (literal string, no container/quote unwrapping). */
export const restoreDirectPathField = z
  .string()
  .trim()
  .min(1, "Source path cannot be empty")
  .max(1024, "Path exceeds maximum allowed length of 1024 characters");

/** Direct MCP backup path field for `sqlite_verify_backup` (literal string, no container/quote unwrapping). */
export const verifyDirectPathField = z
  .string()
  .trim()
  .min(1, "Backup path cannot be empty")
  .max(1024, "Path exceeds maximum allowed length of 1024 characters");

function preprocessDirectPathRecord(
  rawVal: unknown,
  documentedKeys: readonly string[],
  canonicalKey: string,
  aliasKeys: readonly string[],
  aliasMap: Record<string, string>,
): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), false)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, documentedKeys);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, canonicalKey, aliasKeys);
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
  stripBlankAliasesWhenCanonicalPopulated(resolved, canonicalKey, aliasKeys);
  const canon = resolved[canonicalKey];
  if (typeof canon === "string" && canon.trim() !== "") {
    const trimmedCanon = canon.trim();
    for (const k of aliasKeys) {
      const aliasVal = resolved[k];
      if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
        Reflect.deleteProperty(resolved, k);
      }
    }
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_restore`:
 * Accepts clean plain objects only, rejects containers/non-plain objects/Symbols/
 * `__proto__`/`constructor`/`prototype`/cycles and undocumented `snake_case` keys,
 * and resolves documented aliases literally.
 */
export function preprocessRestoreDirectInput(rawVal: unknown): unknown {
  return preprocessDirectPathRecord(
    rawVal,
    RESTORE_DIRECT_KEYS,
    "sourcePath",
    RESTORE_DIRECT_ALIAS_KEYS,
    RESTORE_DIRECT_ALIAS_MAP,
  );
}

/**
 * Direct MCP preprocessor for `sqlite_verify_backup`:
 * Accepts clean plain objects only, rejects containers/non-plain objects/Symbols/
 * `__proto__`/`constructor`/`prototype`/cycles and undocumented `snake_case` keys,
 * and resolves documented aliases literally.
 */
export function preprocessVerifyBackupDirectInput(rawVal: unknown): unknown {
  return preprocessDirectPathRecord(
    rawVal,
    VERIFY_DIRECT_KEYS,
    "backupPath",
    VERIFY_DIRECT_ALIAS_KEYS,
    VERIFY_DIRECT_ALIAS_MAP,
  );
}
