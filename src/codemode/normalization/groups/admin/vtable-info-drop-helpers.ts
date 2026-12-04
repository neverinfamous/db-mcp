/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.virtualTableInfo` (`vtableInfo`) and `admin.dropVirtualTable` (`dropVtable`)
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import {
  classifyDropVtablePositionals,
  VTABLE_DROP_IF_EXISTS_KEYS,
  VTABLE_INFO_TABLE_KEYS,
} from "../../../../adapters/sqlite/schemas/virtual/vtable-info-drop-container.js";
import { mergeVtableOptionRecordsChecked } from "../../../../adapters/sqlite/schemas/virtual/vtable-info-drop-record.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  assertPositionalVsOptionsStrict,
  isDirtyAdminArgStrict,
  isUnquotedBlankScalar,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  assignIfUnset,
  coerceOptimizeBoolCmp,
  defineProp,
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
  hasPopulatedKey,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
} from "./pragma-optimize-helpers.js";

const VTABLE_TABLE_KEYS_SET = new Set<string>(VTABLE_INFO_TABLE_KEYS);
const VTABLE_IF_EXISTS_KEYS_SET = new Set<string>(VTABLE_DROP_IF_EXISTS_KEYS);

const VTABLE_STRING_CAMEL_KEYS = new Set([
  "tableName",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "target",
  "schema",
  "database",
  "db",
  "alias",
]);

/** True when targeting Code Mode `admin.virtualTableInfo` or `admin.vtableInfo` (never sibling groups). */
export function isAdminVirtualTableInfoMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") return false;
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) return false;
  return (
    methodName === "virtualTableInfo" ||
    methodName === "vtableInfo" ||
    scopedKey === "admin.virtualTableInfo" ||
    scopedKey === "admin.vtableInfo"
  );
}

/** True when targeting Code Mode `admin.dropVirtualTable` or `admin.dropVtable` (never sibling groups). */
export function isAdminDropVirtualTableMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") return false;
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) return false;
  return (
    methodName === "dropVirtualTable" ||
    methodName === "dropVtable" ||
    scopedKey === "admin.dropVirtualTable" ||
    scopedKey === "admin.dropVtable"
  );
}

const normalizeSingleVtableSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  isDrop: boolean,
): unknown => {
  if (items.length === 0) return {};
  if (items.some((x) => x === undefined || x === null)) {
    return { tableName: rawContainer };
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    if (Array.isArray(first) || isSetObj(first)) {
      return { tableName: rawContainer };
    }
    return isDrop
      ? normalizeAdminDropVirtualTableSingleArg(first)
      : normalizeAdminVirtualTableInfoSingleArg(first);
  }
  return isDrop
    ? normalizeAdminDropVirtualTableArgs(items)
    : normalizeAdminVirtualTableInfoArgs(items);
};

const normalizeSingleVtableInput = (arg: unknown, isDrop: boolean): unknown => {
  if (arg === undefined) return undefined;
  if (arg === null) return { tableName: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { tableName: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true)
    ) {
      return { tableName: arg };
    }
    return normalizeSingleVtableSequence(arg, arg, isDrop);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true)
    ) {
      return { tableName: arg };
    }
    return normalizeSingleVtableSequence(Array.from(arg), arg, isDrop);
  }
  if (isMapObj(arg)) {
    if (
      isDirtyMap(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true)
    ) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true)
      ? arg
      : normalizePragmaObjectArg(plainMap, VTABLE_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, VTABLE_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
};

/**
 * Normalize single-argument Code Mode `admin.virtualTableInfo` / `vtableInfo` calls while
 * preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden own keys,
 * and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminVirtualTableInfoSingleArg(arg: unknown): unknown {
  return normalizeSingleVtableInput(arg, false);
}

/**
 * Normalize single-argument Code Mode `admin.dropVirtualTable` / `dropVtable` calls while
 * preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden own keys,
 * and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminDropVirtualTableSingleArg(arg: unknown): unknown {
  return normalizeSingleVtableInput(arg, true);
}

const prepareMultiVtableArgs = (
  rawArgs: readonly unknown[],
):
  | { earlyReturn: Record<string, unknown> }
  | { records: Record<string, unknown>[]; positionals: unknown[] } => {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { earlyReturn: { tableName: raw } };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanSlotStrict);
  for (const item of unwrapped) {
    if (isDirtyAdminArgStrict(item)) {
      return { earlyReturn: { tableName: item } };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return { earlyReturn: {} };
  }
  return partitionRecordsAndPositionals(definedArgs);
};

const mergeVtableOptionRecords = (
  records: readonly Record<string, unknown>[],
  isDrop: boolean,
): Record<string, unknown> => {
  const res = mergeVtableOptionRecordsChecked(
    records,
    isDrop,
    coerceOptimizeBoolCmp,
  );
  if (!res.ok) {
    throw new ValidationError(res.reason);
  }
  return res.record;
};

const assertDropIfExistsMatch = (
  posIfExists: unknown,
  opts: Record<string, unknown>,
): void => {
  if (posIfExists === undefined || posIfExists === null) {
    return;
  }
  const posCoerced = coerceOptimizeBoolCmp(posIfExists);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !VTABLE_IF_EXISTS_KEYS_SET.has(optKey) ||
      optVal === undefined ||
      optVal === null
    ) {
      continue;
    }
    const optCoerced = coerceOptimizeBoolCmp(optVal);
    if (
      typeof posCoerced !== "boolean" ||
      typeof optCoerced !== "boolean" ||
      posCoerced !== optCoerced
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'ifExists' values: specify only one ifExists or ensure they match",
      );
    }
  }
};

const applyVtableStringPositionals = (
  mergedOpts: Record<string, unknown>,
  stringPositionals: readonly string[],
  hasAnyPositionals: boolean,
): void => {
  const { posTarget: posTable, posSchema } =
    resolveTargetSchemaPositionals(stringPositionals);

  assertPositionalVsOptionsStrict(
    "tableName",
    posTable,
    mergedOpts,
    VTABLE_TABLE_KEYS_SET,
    valuesTrimEqual,
  );
  assertBlankPositionalDoesNotConflict(
    "tableName",
    posTable,
    mergedOpts,
    VTABLE_TABLE_KEYS_SET,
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
  if (hasAnyPositionals) {
    for (const k of SCHEMA_KEYS) {
      if (!Object.hasOwn(mergedOpts, k)) continue;
      const v = mergedOpts[k];
      if (v !== undefined && v !== null && isUnquotedBlankScalar(v)) {
        throw new ValidationError(
          "Conflicting positional and options 'schema' values: specify only one schema or ensure they match",
        );
      }
    }
  }

  assignIfUnset(mergedOpts, "tableName", posTable, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.virtualTableInfo(...)` / `vtableInfo(...)`
 * calls while gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides, blank overrides, `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminVirtualTableInfoArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiVtableArgs(rawArgs);
  if ("earlyReturn" in prep) return prep.earlyReturn;
  const mergedOpts = mergeVtableOptionRecords(prep.records, false);
  if (prep.positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: virtualTableInfo. Expected at most 'tableName' and 'schema' plus an optional options object.",
    );
  }
  const stringPositionals: string[] = [];
  for (const pos of prep.positionals) {
    if (typeof pos !== "string") {
      return { ...mergedOpts, tableName: pos };
    }
    stringPositionals.push(pos);
  }
  applyVtableStringPositionals(
    mergedOpts,
    stringPositionals,
    stringPositionals.length > 0,
  );
  return mergedOpts;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.dropVirtualTable(...)` / `dropVtable(...)`
 * calls while gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides, blank overrides, `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminDropVirtualTableArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiVtableArgs(rawArgs);
  if ("earlyReturn" in prep) return prep.earlyReturn;
  const mergedOpts = mergeVtableOptionRecords(prep.records, true);
  if (prep.positionals.length > 3) {
    throw new ValidationError(
      "Too many positional arguments for method: dropVirtualTable. Expected at most 'tableName', 'schema', and 'ifExists' plus an optional options object.",
    );
  }
  for (const pos of prep.positionals) {
    if (
      typeof pos !== "string" &&
      typeof pos !== "number" &&
      typeof pos !== "bigint" &&
      typeof pos !== "boolean"
    ) {
      return { ...mergedOpts, tableName: pos };
    }
  }

  const hasPopulatedTable = hasPopulatedKey(
    mergedOpts,
    VTABLE_TABLE_KEYS_SET,
    false,
  );
  const split = classifyDropVtablePositionals(
    prep.positionals,
    hasPopulatedTable,
  );
  if (split.kind !== "ok") {
    throw new ValidationError(
      split.kind === "tooManyBools"
        ? "Too many boolean positional arguments for method: dropVirtualTable. Expected at most 'ifExists'."
        : "Too many string positional arguments for method: dropVirtualTable. Expected at most 'tableName' and 'schema'.",
    );
  }

  const posIfExists = split.boolPositionals[0];
  applyVtableStringPositionals(
    mergedOpts,
    split.stringPositionals,
    prep.positionals.length > 0,
  );
  assertDropIfExistsMatch(posIfExists, mergedOpts);

  if (
    posIfExists !== undefined &&
    !hasPopulatedKey(mergedOpts, VTABLE_IF_EXISTS_KEYS_SET, true)
  ) {
    defineProp(mergedOpts, "ifExists", posIfExists);
  }
  return mergedOpts;
}
