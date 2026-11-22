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

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values for `sqlite_migration_status`. */
export const INVALID_MIGRATION_STATUS_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-status-direct-input",
);

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values for `sqlite_migration_history`. */
export const INVALID_MIGRATION_HISTORY_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-migration-history-direct-input",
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

const HISTORY_DIRECT_OPTIONAL_KEYS = new Set<string>([
  "status",
  "sourceSystem",
  "limit",
  "offset",
  "compact",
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

const isMapLike = (val: unknown): val is object & Iterable<[unknown, unknown]> => {
  if (val instanceof Map) {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  try {
    Map.prototype.entries.call(val);
    return true;
  } catch {
    return false;
  }
};

const isSetLike = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Set) {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  try {
    Set.prototype.values.call(val);
    return true;
  } catch {
    return false;
  }
};

const mapToCleanRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
  invalidSentinel: symbol,
): unknown => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenMigrationOwnKeys(mapVal)
  ) {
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

/** Shared Direct MCP zero-arg preprocessor for `sqlite_migration_init` and `sqlite_migration_status`. */
export const preprocessMigrationZeroArgDirectInput = (
  rawVal: unknown,
  invalidSentinel: symbol = INVALID_MIGRATION_INIT_DIRECT_INPUT,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (typeof rawVal !== "object" || rawVal === null) {
    return invalidSentinel;
  }
  return copyCleanPlainObject(rawVal, invalidSentinel, true);
};

/** Direct MCP preprocessor for `sqlite_migration_init`. */
export const preprocessMigrationInitDirectInput = (
  rawVal: unknown,
): unknown =>
  preprocessMigrationZeroArgDirectInput(
    rawVal,
    INVALID_MIGRATION_INIT_DIRECT_INPUT,
  );

/** Direct MCP preprocessor for `sqlite_migration_status`. */
export const preprocessMigrationStatusDirectInput = (
  rawVal: unknown,
): unknown =>
  preprocessMigrationZeroArgDirectInput(
    rawVal,
    INVALID_MIGRATION_STATUS_DIRECT_INPUT,
  );

const unwrapMigrationCodeModeContainerImpl = (
  rawVal: unknown,
  allowOptionalEmpty: boolean,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return allowOptionalEmpty ? {} : INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  if (isSetLike(rawVal)) {
    if (
      hasExtraContainerProperties(rawVal, false) ||
      hasForbiddenMigrationOwnKeys(rawVal)
    ) {
      return INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    const items = Array.from(rawVal);
    if (items.length === 0) {
      return allowOptionalEmpty ? {} : INVALID_MIGRATION_CODE_MODE_INPUT;
    }
    if (items.length === 1) {
      const first = items[0];
      if (first === undefined || first === null) {
        return allowOptionalEmpty ? {} : INVALID_MIGRATION_CODE_MODE_INPUT;
      }
      if (typeof first !== "object") {
        return INVALID_MIGRATION_CODE_MODE_INPUT;
      }
      if (isMapLike(first)) {
        return mapToCleanRecord(first, INVALID_MIGRATION_CODE_MODE_INPUT);
      }
      return copyCleanPlainObject(
        first,
        INVALID_MIGRATION_CODE_MODE_INPUT,
        false,
      );
    }
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  if (isMapLike(rawVal)) {
    return mapToCleanRecord(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT);
  }
  if (typeof rawVal !== "object") {
    return INVALID_MIGRATION_CODE_MODE_INPUT;
  }
  return copyCleanPlainObject(rawVal, INVALID_MIGRATION_CODE_MODE_INPUT, false);
};

/** Code Mode container unwrapper for optional-arg migration tools (`init`, `status`, `history`). */
export const unwrapMigrationOptionalCodeModeContainer = (
  rawVal: unknown,
): unknown => unwrapMigrationCodeModeContainerImpl(rawVal, true);

/** Code Mode preprocessor for `sqlite_migration_init`. */
export const preprocessMigrationInitCodeModeInput = (
  rawVal: unknown,
): unknown => unwrapMigrationOptionalCodeModeContainer(rawVal);

/** Code Mode preprocessor for `sqlite_migration_status`. */
export const preprocessMigrationStatusCodeModeInput = (
  rawVal: unknown,
): unknown => unwrapMigrationOptionalCodeModeContainer(rawVal);

/** Direct MCP preprocessor for `sqlite_migration_history`. */
export const preprocessMigrationHistoryDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (typeof rawVal !== "object" || rawVal === null) {
    return INVALID_MIGRATION_HISTORY_DIRECT_INPUT;
  }
  const clean = copyCleanPlainObject(
    rawVal,
    INVALID_MIGRATION_HISTORY_DIRECT_INPUT,
    true,
    HISTORY_DIRECT_OPTIONAL_KEYS,
  );
  if (
    isRecord(clean) &&
    typeof clean["offset"] === "number" &&
    Object.is(clean["offset"], -0)
  ) {
    defineCleanMigrationProperty(clean, "offset", 0);
  }
  return clean;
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

/** Code Mode container unwrapper for `sqlite_migration_record`, `apply`, and `rollback`. */
export const unwrapMigrationCodeModeContainer = (rawVal: unknown): unknown =>
  unwrapMigrationCodeModeContainerImpl(rawVal, false);
