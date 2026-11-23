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
  assertStringGroupMatch,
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
  unwrapCleanArg,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";
import {
  isDirtyOrNonPlainArg,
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

/** True when targeting Code Mode `admin.pragmaTableInfo` or its `admin.tableInfo` alias. */
export function isAdminPragmaTableInfoMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "pragmaTableInfo" ||
    methodName === "tableInfo" ||
    scopedKey === "admin.pragmaTableInfo" ||
    scopedKey === "admin.tableInfo"
  );
}

const unwrapPragmaTableInfoSequence = (items: readonly unknown[]): unknown => {
  if (items.length === 0) return {};
  if (items.length === 1) {
    return items[0] === undefined
      ? {}
      : normalizeAdminPragmaTableInfoSingleArg(items[0]);
  }
  return normalizeAdminPragmaTableInfoArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.pragmaTableInfo` / `admin.tableInfo` calls
 * while preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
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
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { table: arg };
    }
    return unwrapPragmaTableInfoSequence(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { table: arg };
    }
    return unwrapPragmaTableInfoSequence(Array.from(arg));
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizePragmaObjectArg(plainMap, PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS);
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
 * positional/options overrides, `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminPragmaTableInfoArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainArg(raw)) {
      return { table: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainArg(item)) {
      return { table: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    PRAGMA_TABLE_INFO_STRING_CAMEL_KEYS,
    false,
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

  assertStringGroupMatch(
    "table",
    posTable,
    mergedOpts,
    PRAGMA_TABLE_INFO_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );

  assignIfUnset(mergedOpts, "table", posTable, true);
  assignIfUnset(mergedOpts, "schema", posSchema, true);
  return mergedOpts;
}
