/**
 * Direct MCP Input Preprocessing & Field Schemas for Attach/Detach Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, case coercion, blank canonical
 * overrides, or shared `filepath` stripping on `sqlite_detach_database`,
 * while preserving documented optional `null` -> `undefined` semantics and
 * documented registration aliases.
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
  preprocessDirectPlainAliasRecord,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./backup-analyze-direct-preprocess.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
} from "./backup-analyze-preprocess.js";

const ATTACH_DIRECT_PATH_ALIAS_MAP: Record<string, string> = {
  filePath: "filepath",
  file_path: "filepath",
  path: "filepath",
  file: "filepath",
  targetPath: "filepath",
  target_path: "filepath",
  sourcePath: "filepath",
  source_path: "filepath",
};

const ATTACH_DIRECT_SCHEMA_ALIAS_MAP: Record<string, string> = {
  schema: "alias",
  database: "alias",
  db: "alias",
  name: "alias",
  target: "alias",
};

const ATTACH_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...ATTACH_DIRECT_PATH_ALIAS_MAP,
  ...ATTACH_DIRECT_SCHEMA_ALIAS_MAP,
};

const ATTACH_DIRECT_PATH_ALIASES = Object.keys(ATTACH_DIRECT_PATH_ALIAS_MAP);
const ATTACH_DIRECT_SCHEMA_ALIASES = Object.keys(
  ATTACH_DIRECT_SCHEMA_ALIAS_MAP,
);

const ATTACH_DIRECT_KEYS = [
  "filepath",
  ...ATTACH_DIRECT_PATH_ALIASES,
  "alias",
  ...ATTACH_DIRECT_SCHEMA_ALIASES,
] as const;

const ATTACH_DIRECT_GROUPS = [
  { canonicalKey: "filepath", aliasKeys: ATTACH_DIRECT_PATH_ALIASES },
  { canonicalKey: "alias", aliasKeys: ATTACH_DIRECT_SCHEMA_ALIASES },
] as const;

const DETACH_DIRECT_KEYS = ["alias", ...ATTACH_DIRECT_SCHEMA_ALIASES] as const;

const DETACH_DIRECT_GROUPS = [
  { canonicalKey: "alias", aliasKeys: ATTACH_DIRECT_SCHEMA_ALIASES },
] as const;

/** Direct MCP filepath field for `sqlite_attach_database` (literal string, no quote/case coercion). */
export const attachDirectPathField = z
  .string()
  .max(1024, "Path exceeds maximum allowed length of 1024 characters")
  .refine(
    (s) => s === "" || s.trim().length > 0,
    "Database filepath cannot be whitespace-only (use '' for an unnamed temporary database or ':memory:' for in-memory)",
  )
  .transform((s) => s.trim());

/** Direct MCP schema alias field for `sqlite_attach_database` and `sqlite_detach_database`. */
export const attachDetachDirectAliasField = z
  .string()
  .trim()
  .max(64, "Alias exceeds maximum allowed length of 64 characters")
  .regex(
    /^[a-zA-Z_]\w*$/,
    "Alias must start with a letter or underscore and contain only alphanumeric characters",
  );

/** Collapse matching trimmed alias keys onto the canonical key in Direct MCP objects. */
function deduplicateTrimmedAttachAliases(
  val: unknown,
  groups: readonly { canonicalKey: string; aliasKeys: readonly string[] }[],
): unknown {
  if (!isRecord(val)) {
    return val;
  }
  for (const { canonicalKey, aliasKeys } of groups) {
    const canon = val[canonicalKey];
    if (
      typeof canon !== "string" ||
      (canon.trim() === "" && !(canonicalKey === "filepath" && canon === ""))
    ) {
      continue;
    }
    const trimmedCanon = canon.trim();
    for (const k of aliasKeys) {
      const aliasVal = val[k];
      if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
        Reflect.deleteProperty(val, k);
      }
    }
  }
  return val;
}

/**
 * Strip whitespace-only secondary `filepath` aliases (e.g. `"   "`) when `filepath`
 * is populated, while preserving `""` (valid unnamed temp DB) so conflicting
 * `{ filepath: ":memory:", filePath: "" }` fails symmetrically regardless of key order.
 */
function stripWhitespaceOnlyAttachPathAliases(obj: Record<string, unknown>): void {
  const canon = obj["filepath"];
  if (typeof canon !== "string" || (canon !== "" && canon.trim() === "")) {
    return;
  }
  for (const k of ATTACH_DIRECT_PATH_ALIASES) {
    const val = obj[k];
    if (typeof val === "string" && val.length > 0 && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
}

/**
 * Direct MCP preprocessor for `sqlite_attach_database`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and blank canonical
 * overrides, and resolves documented aliases literally without quote stripping or
 * container unwrapping.
 */
export function preprocessAttachDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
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
  const cleaned = omitNullishDocumentedKeys(safeObj, ATTACH_DIRECT_KEYS);
  stripWhitespaceOnlyAttachPathAliases(cleaned);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    ATTACH_DIRECT_ALIAS_MAP,
  );
  stripWhitespaceOnlyAttachPathAliases(resolved);
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  return deduplicateTrimmedAttachAliases(resolved, ATTACH_DIRECT_GROUPS);
}

/**
 * Direct MCP preprocessor for `sqlite_detach_database`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles, blank canonical
 * overrides, and undocumented `filepath` keys, and resolves documented aliases literally.
 */
export function preprocessDetachDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  return deduplicateTrimmedAttachAliases(
    preprocessDirectPlainAliasRecord(
      rawVal,
      DETACH_DIRECT_KEYS,
      ATTACH_DIRECT_SCHEMA_ALIAS_MAP,
      DETACH_DIRECT_GROUPS,
    ),
    DETACH_DIRECT_GROUPS,
  );
}
