/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_migration_risks` and `sqlite_storage_analysis`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/introspection/risks-and-storage.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_MIGRATION_RISKS_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-risks-direct-input",
);

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_STORAGE_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-storage-direct-input",
);

const FORBIDDEN_RISKS_STORAGE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const MIGRATION_RISKS_DIRECT_KEYS = new Set<string>([
  "statements",
  "statement",
  "sql",
]);

const STORAGE_ANALYSIS_DIRECT_KEYS = new Set<string>([
  "includeTableDetails",
  "excludeSystemTables",
  "limit",
]);

const hasForbiddenOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_RISKS_STORAGE_OWN_KEYS.has(key),
  );

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

const defineCleanProperty = (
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

/** Convert JSON `null` to `undefined` for optional Direct MCP registration slots. */
export const directRisksStorageNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const preprocessDirectObjectInput = (
  rawVal: unknown,
  optionalKeys: ReadonlySet<string>,
  invalidSentinel: symbol,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenOwnKeys(rawVal)
  ) {
    return invalidSentinel;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_RISKS_STORAGE_OWN_KEYS.has(k) || isDirtyPrimitive(v)) {
      return invalidSentinel;
    }
    if (typeof v === "object" && v !== null) {
      if (
        !Array.isArray(v) ||
        hasExtraContainerProperties(v, true) ||
        hasForbiddenOwnKeys(v)
      ) {
        return invalidSentinel;
      }
      for (const item of v) {
        if (
          isDirtyPrimitive(item) ||
          (typeof item === "object" && item !== null)
        ) {
          return invalidSentinel;
        }
      }
    }
    if (optionalKeys.has(k) && (v === null || v === undefined)) {
      continue;
    }
    defineCleanProperty(clean, k, v);
  }
  return clean;
};

/** Direct MCP preprocessor for `sqlite_storage_analysis`. */
export const preprocessStorageAnalysisDirectInput = (
  rawVal: unknown,
): unknown =>
  preprocessDirectObjectInput(
    rawVal,
    STORAGE_ANALYSIS_DIRECT_KEYS,
    INVALID_STORAGE_DIRECT_INPUT,
  );

/** Direct MCP preprocessor for `sqlite_migration_risks`. */
export const preprocessMigrationRisksDirectInput = (
  rawVal: unknown,
): unknown =>
  preprocessDirectObjectInput(
    rawVal,
    MIGRATION_RISKS_DIRECT_KEYS,
    INVALID_MIGRATION_RISKS_DIRECT_INPUT,
  );
