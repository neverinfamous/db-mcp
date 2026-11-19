/**
 * Direct MCP & Code Mode Input Preprocessors for Migration Tools
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/migration/` avoids circular ESM imports with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values for `sqlite_migration_init`. */
export const INVALID_MIGRATION_INIT_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-init-direct-input",
);

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values for `sqlite_migration_record`. */
export const INVALID_MIGRATION_RECORD_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-record-direct-input",
);

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values for `sqlite_migration_rollback`. */
export const INVALID_MIGRATION_ROLLBACK_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-rollback-direct-input",
);

/** Sentinel emitted when Code Mode preprocessing rejects dirty containers or invalid objects. */
export const INVALID_MIGRATION_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-migration-code-mode-input",
);

const ROLLBACK_DIRECT_OPTIONAL_KEYS = new Set<string>([
  "id",
  "version",
  "dryRun",
]);

/** Convert JSON `null` to `undefined` for optional Direct MCP registration slots. */
export const directMigrationNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const FORBIDDEN_MIGRATION_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const hasForbiddenMigrationOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_MIGRATION_OWN_KEYS.has(key),
  );

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

export const defineCleanMigrationProperty = (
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

const isMapLike = (val: unknown): val is object & Iterable<[unknown, unknown]> =>
  val instanceof Map ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Map]" &&
    Symbol.iterator in val);

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Set]" &&
    Symbol.iterator in val);

const mapToCleanRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
  invalidSentinel: symbol,
): unknown => {
  if (hasExtraContainerProperties(mapVal, false)) {
    return invalidSentinel;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (typeof k === "symbol" || (typeof k === "object" && k !== null)) {
      return invalidSentinel;
    }
    const keyStr = String(k);
    if (
      FORBIDDEN_MIGRATION_OWN_KEYS.has(keyStr) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return invalidSentinel;
    }
    defineCleanMigrationProperty(clean, keyStr, v);
  }
  return clean;
};

const copyCleanPlainObject = (
  rawVal: object,
  invalidSentinel: symbol,
  rejectObjectValues: boolean,
  stripNullKeys?: ReadonlySet<string>,
): unknown => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenMigrationOwnKeys(rawVal)
  ) {
    return invalidSentinel;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_MIGRATION_OWN_KEYS.has(k) ||
      (rejectObjectValues
        ? isDirtyPrimitive(v) || (typeof v === "object" && v !== null)
        : typeof v === "symbol" || typeof v === "function")
    ) {
      return invalidSentinel;
    }
    if (stripNullKeys?.has(k) && (v === null || v === undefined)) {
      continue;
    }
    defineCleanMigrationProperty(clean, k, v);
  }
  return clean;
};

/** Direct MCP preprocessor for `sqlite_migration_init`. */
export const preprocessMigrationInitDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return {};
  }
  if (typeof rawVal !== "object") {
    return INVALID_MIGRATION_INIT_DIRECT_INPUT;
  }
  return copyCleanPlainObject(
    rawVal,
    INVALID_MIGRATION_INIT_DIRECT_INPUT,
    false,
  );
};

/** Code Mode preprocessor for `sqlite_migration_init`. */
export const preprocessMigrationInitCodeModeInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return {};
  }
  if (isSetLike(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    const items = Array.from(rawVal);
    if (items.length === 0) {
      return {};
    }
    if (items.length === 1) {
      const first = items[0];
      if (first === undefined || first === null) {
        return {};
      }
      if (isMapLike(first)) {
        return mapToCleanRecord(first, INVALID_MIGRATION_CODE_MODE_INPUT);
      }
      if (typeof first === "object") {
        return copyCleanPlainObject(
          first,
          INVALID_MIGRATION_CODE_MODE_INPUT,
          false,
        );
      }
    }
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  if (isMapLike(rawVal)) {
    return mapToCleanRecord(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT);
  }
  if (typeof rawVal !== "object") {
    return rawVal;
  }
  return copyCleanPlainObject(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT, false);
};

/** Direct MCP preprocessor for `sqlite_migration_record` and `sqlite_migration_apply`. */
export const preprocessMigrationRecordDirectInput = (
  rawVal: unknown,
): unknown => {
  if (typeof rawVal !== "object" || rawVal === null) {
    return INVALID_MIGRATION_RECORD_DIRECT_INPUT;
  }
  return copyCleanPlainObject(
    rawVal,
    INVALID_MIGRATION_RECORD_DIRECT_INPUT,
    true,
  );
};

/** Direct MCP preprocessor for `sqlite_migration_rollback`. */
export const preprocessMigrationRollbackDirectInput = (
  rawVal: unknown,
): unknown => {
  if (typeof rawVal !== "object" || rawVal === null) {
    return INVALID_MIGRATION_ROLLBACK_DIRECT_INPUT;
  }
  return copyCleanPlainObject(
    rawVal,
    INVALID_MIGRATION_ROLLBACK_DIRECT_INPUT,
    true,
    ROLLBACK_DIRECT_OPTIONAL_KEYS,
  );
};

/** Code Mode container unwrapper for `sqlite_migration_record`. */
export const unwrapMigrationCodeModeContainer = (rawVal: unknown): unknown => {
  if (typeof rawVal !== "object" || rawVal === null) {
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  if (isSetLike(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    const items = Array.from(rawVal);
    if (items.length !== 1) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    const first = items[0];
    if (typeof first !== "object" || first === null) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    if (isMapLike(first)) {
      return mapToCleanRecord(first, INVALID_MIGRATION_CODE_MODE_INPUT);
    }
    return copyCleanPlainObject(first, INVALID_MIGRATION_CODE_MODE_INPUT, false);
  }
  if (isMapLike(rawVal)) {
    return mapToCleanRecord(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT);
  }
  return copyCleanPlainObject(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT, false);
};
