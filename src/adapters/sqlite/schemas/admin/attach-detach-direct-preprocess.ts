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
  omitNullishDocumentedKeys,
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

const DETACH_DIRECT_KEYS = ["alias", ...ATTACH_DIRECT_SCHEMA_ALIASES] as const;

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

/**
 * Direct MCP preprocessor for `sqlite_attach_database`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__` and blank canonical overrides, and resolves documented
 * aliases literally without quote stripping or container unwrapping.
 */
export function preprocessAttachDirectInput(rawVal: unknown): unknown {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, ATTACH_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "filepath",
    ATTACH_DIRECT_PATH_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    ATTACH_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "filepath",
    ATTACH_DIRECT_PATH_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_detach_database`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__`, blank canonical overrides, and undocumented `filepath`
 * keys, and resolves documented aliases literally.
 */
export function preprocessDetachDirectInput(rawVal: unknown): unknown {
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, DETACH_DIRECT_KEYS);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    ATTACH_DIRECT_SCHEMA_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "alias",
    ATTACH_DIRECT_SCHEMA_ALIASES,
  );
  return resolved;
}
