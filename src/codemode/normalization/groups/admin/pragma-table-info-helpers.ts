/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.pragmaTableInfo` (`admin.tableInfo`)
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  assertPositionalVsOptionsStrict,
  isDirtyAdminArgStrict,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  assignIfUnset,
  identifiersEqual,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  resolveTargetSchemaPositionals,
  SCHEMA_KEYS,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";
import {
  assertBlankPositionalDoesNotConflict,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
} from "./pragma-optimize-helpers.js";

const PRAGMA_TABLE_INFO_TABLE_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
]);

const PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS = new Set([
  "table",
  "tableName",
  "tbl",
  "target",
  "name",
  "schema",
  "database",
  "db",
  "alias",
]);

/** True when targeting Code Mode `admin.pragmaTableInfo` or its `admin.tableInfo` alias (never another group). */
export function isAdminPragmaTableInfoMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return (
    methodName === "pragmaTableInfo" ||
    methodName === "tableInfo" ||
    scopedKey === "admin.pragmaTableInfo" ||
    scopedKey === "admin.tableInfo"
  );
}

const unwrapPragmaTableInfoSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
): unknown => {
  if (items.length === 0) return {};
  if (items.some((x) => x === undefined || x === null)) {
    return { table: rawContainer };
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    if (Array.isArray(first) || isSetObj(first)) {
      return { table: rawContainer };
    }
    return normalizeAdminPragmaTableInfoSingleArg(first);
  }
  return normalizeAdminPragmaTableInfoArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.pragmaTableInfo` / `admin.tableInfo` calls
 * while preserving dirty/sparse/nullish/nested/cyclic containers, non-plain prototypes,
 * Symbols, forbidden own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminPragmaTableInfoSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { table: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { table: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { table: arg };
    }
    return unwrapPragmaTableInfoSequence(arg, arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { table: arg };
    }
    return unwrapPragmaTableInfoSequence(Array.from(arg), arg);
  }
  if (isMapObj(arg)) {
    if (
      isDirtyMap(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizePragmaObjectArg(
      plainMap,
      PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS,
    );
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.pragmaTableInfo(...)` / `tableInfo(...)`
 * calls while gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides, multi-record blank overrides, `snake_case` collisions,
 * dirty containers, and non-plain objects.
 */
export function normalizeAdminPragmaTableInfoArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { table: raw };
    }
  }
  const definedArgs = rawArgs
    .map(unwrapCleanSlotStrict)
    .filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS,
    false,
    [PRAGMA_TABLE_INFO_TABLE_KEYS, SCHEMA_KEYS],
  );

  if (positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: pragmaTableInfo. Expected at most 'table' and 'schema' plus an optional options object.",
    );
  }
  for (const pos of positionals) {
    if (typeof pos !== "string") {
      return { ...mergedOpts, table: pos };
    }
  }

  const { posTarget: posTable, posSchema } =
    resolveTargetSchemaPositionals(positionals);

  assertPositionalVsOptionsStrict(
    "table",
    posTable,
    mergedOpts,
    PRAGMA_TABLE_INFO_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertBlankPositionalDoesNotConflict(
    "table",
    posTable,
    mergedOpts,
    PRAGMA_TABLE_INFO_TABLE_KEYS,
  );
  assertPositionalVsOptionsStrict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertBlankPositionalDoesNotConflict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
  );

  assignIfUnset(mergedOpts, "table", posTable, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
  return mergedOpts;
}
