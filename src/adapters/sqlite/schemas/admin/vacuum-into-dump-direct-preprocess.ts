/**
 * Direct MCP Input Preprocessing & Field Schemas for VACUUM INTO and SQL Dump
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, blank/quoted-empty canonical overrides,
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
import { deduplicateMatchingDirectStringAliases } from "./pragma-direct-preprocess.js";
import type { PragmaAliasConflictGroup } from "./pragma-preprocess.js";

const OUTPUT_SCHEMA_DIRECT_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  alias: "schema",
  db: "schema",
};

const OUTPUT_SCHEMA_DIRECT_ALIASES = Object.keys(
  OUTPUT_SCHEMA_DIRECT_ALIAS_MAP,
);

const VACUUM_INTO_DIRECT_PATH_ALIAS_MAP: Record<string, string> = {
  targetPath: "outputPath",
  backupPath: "outputPath",
  filePath: "outputPath",
  filepath: "outputPath",
  path: "outputPath",
  file: "outputPath",
  destination: "outputPath",
  dest: "outputPath",
};

const VACUUM_INTO_DIRECT_PATH_ALIASES = Object.keys(
  VACUUM_INTO_DIRECT_PATH_ALIAS_MAP,
);

const VACUUM_INTO_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...VACUUM_INTO_DIRECT_PATH_ALIAS_MAP,
  ...OUTPUT_SCHEMA_DIRECT_ALIAS_MAP,
};

const VACUUM_INTO_DIRECT_KEYS = [
  "outputPath",
  ...VACUUM_INTO_DIRECT_PATH_ALIASES,
  "schema",
  ...OUTPUT_SCHEMA_DIRECT_ALIASES,
] as const;

const DUMP_DIRECT_PATH_ALIAS_MAP: Record<string, string> = {
  targetPath: "outputPath",
  backupPath: "outputPath",
  dumpPath: "outputPath",
  sqlPath: "outputPath",
  exportPath: "outputPath",
  filePath: "outputPath",
  filepath: "outputPath",
  path: "outputPath",
  file: "outputPath",
  destination: "outputPath",
  dest: "outputPath",
};

const DUMP_DIRECT_PATH_ALIASES = Object.keys(DUMP_DIRECT_PATH_ALIAS_MAP);

const DUMP_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...DUMP_DIRECT_PATH_ALIAS_MAP,
  ...OUTPUT_SCHEMA_DIRECT_ALIAS_MAP,
};

const DUMP_DIRECT_KEYS = [
  "outputPath",
  ...DUMP_DIRECT_PATH_ALIASES,
  "schema",
  ...OUTPUT_SCHEMA_DIRECT_ALIASES,
] as const;

export const VACUUM_INTO_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "outputPath",
      aliasKeys: VACUUM_INTO_DIRECT_PATH_ALIASES,
      label: "outputPath",
    },
    {
      canonicalKey: "schema",
      aliasKeys: OUTPUT_SCHEMA_DIRECT_ALIASES,
      label: "schema",
    },
  ];

export const DUMP_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "outputPath",
      aliasKeys: DUMP_DIRECT_PATH_ALIASES,
      label: "outputPath",
    },
    {
      canonicalKey: "schema",
      aliasKeys: OUTPUT_SCHEMA_DIRECT_ALIASES,
      label: "schema",
    },
  ];

/** Direct MCP output path field for `sqlite_vacuum_into` and `sqlite_dump` (literal string, no container/quote unwrapping). */
export const outputDirectPathField = z
  .string()
  .trim()
  .min(1, "Output path cannot be empty")
  .max(1024, "Path exceeds maximum allowed length of 1024 characters");

function preprocessDirectOutputWithSchemaInput(
  rawVal: unknown,
  documentedKeys: readonly string[],
  pathAliases: readonly string[],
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
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "outputPath", pathAliases);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "schema",
    OUTPUT_SCHEMA_DIRECT_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "outputPath", pathAliases);
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "schema",
    OUTPUT_SCHEMA_DIRECT_ALIASES,
  );
  deduplicateMatchingDirectStringAliases(resolved, "outputPath", pathAliases);
  deduplicateMatchingDirectStringAliases(
    resolved,
    "schema",
    OUTPUT_SCHEMA_DIRECT_ALIASES,
  );
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_vacuum_into`:
 * Accepts clean plain objects only, rejects containers/non-plain objects/Symbols/`__proto__`
 * and undocumented `snake_case` keys, and resolves documented aliases literally.
 */
export function preprocessVacuumIntoDirectInput(rawVal: unknown): unknown {
  return preprocessDirectOutputWithSchemaInput(
    rawVal,
    VACUUM_INTO_DIRECT_KEYS,
    VACUUM_INTO_DIRECT_PATH_ALIASES,
    VACUUM_INTO_DIRECT_ALIAS_MAP,
  );
}

/**
 * Direct MCP preprocessor for `sqlite_dump`:
 * Accepts clean plain objects only, rejects containers/non-plain objects/Symbols/`__proto__`
 * and undocumented `snake_case` keys, and resolves documented aliases literally.
 */
export function preprocessSqlDumpDirectInput(rawVal: unknown): unknown {
  return preprocessDirectOutputWithSchemaInput(
    rawVal,
    DUMP_DIRECT_KEYS,
    DUMP_DIRECT_PATH_ALIASES,
    DUMP_DIRECT_ALIAS_MAP,
  );
}
