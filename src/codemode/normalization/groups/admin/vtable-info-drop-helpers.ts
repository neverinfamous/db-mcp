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
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  assertStringGroupMatch,
  assignIfUnset,
  coerceOptimizeBoolCmp,
  defineProp,
  identifiersEqual,
  isBlankLiteral,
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
  hasPopulatedKey,
  isDirtyOrNonPlainArg,
  mergePragmaOptionRecords,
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

/** True when targeting Code Mode `admin.virtualTableInfo` or `admin.vtableInfo`. */
export function isAdminVirtualTableInfoMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "virtualTableInfo" ||
    methodName === "vtableInfo" ||
    scopedKey === "admin.virtualTableInfo" ||
    scopedKey === "admin.vtableInfo"
  );
}

/** True when targeting Code Mode `admin.dropVirtualTable` or `admin.dropVtable`. */
export function isAdminDropVirtualTableMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "dropVirtualTable" ||
    methodName === "dropVtable" ||
    scopedKey === "admin.dropVirtualTable" ||
    scopedKey === "admin.dropVtable"
  );
}

const unwrapNonNullishCleanArg = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) return arg;
  if (isSetObj(arg)) {
    const items = Array.from(arg);
    return items.length === 1 && items[0] !== undefined && items[0] !== null
      ? items[0]
      : arg;
  }
  if (Array.isArray(arg)) {
    return arg.length === 1 && arg[0] !== undefined && arg[0] !== null
      ? (arg as unknown[])[0]
      : arg;
  }
  if (isMapObj(arg)) {
    return mapToSafePlainObject(arg);
  }
  return arg;
};

const normalizeSingleVtableSequence = (
  items: readonly unknown[],
  isDrop: boolean,
): unknown => {
  if (items.length === 0) return {};
  if (items.length === 1) {
    if (items[0] === undefined) return {};
    return isDrop
      ? normalizeAdminDropVirtualTableSingleArg(items[0])
      : normalizeAdminVirtualTableInfoSingleArg(items[0]);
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
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { tableName: arg };
    }
    return normalizeSingleVtableSequence(arg, isDrop);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { tableName: arg };
    }
    return normalizeSingleVtableSequence(Array.from(arg), isDrop);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, isDrop)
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
    if (isDirtyOrNonPlainArg(raw)) {
      return { earlyReturn: { tableName: raw } };
    }
  }
  const unwrapped = rawArgs.map(unwrapNonNullishCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainArg(item)) {
      return { earlyReturn: { tableName: item } };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return { earlyReturn: {} };
  }
  return partitionRecordsAndPositionals(definedArgs);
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
): void => {
  const { posTarget: posTable, posSchema } =
    resolveTargetSchemaPositionals(stringPositionals);

  assertStringGroupMatch(
    "tableName",
    posTable,
    mergedOpts,
    VTABLE_TABLE_KEYS_SET,
    valuesTrimEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );

  if (
    posTable !== undefined &&
    !hasPopulatedKey(mergedOpts, VTABLE_TABLE_KEYS_SET, false) &&
    (!isBlankLiteral(posTable) || !("tableName" in mergedOpts))
  ) {
    assignIfUnset(mergedOpts, "tableName", posTable, true);
  }
  if (
    posSchema !== undefined &&
    !hasPopulatedKey(mergedOpts, SCHEMA_KEYS, false)
  ) {
    assignIfUnset(mergedOpts, "schema", posSchema, true);
  }
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.virtualTableInfo(...)` / `vtableInfo(...)`
 * calls while gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides, `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminVirtualTableInfoArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiVtableArgs(rawArgs);
  if ("earlyReturn" in prep) return prep.earlyReturn;
  const mergedOpts = mergePragmaOptionRecords(
    prep.records,
    VTABLE_STRING_CAMEL_KEYS,
    false,
  );
  if (prep.positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: virtualTableInfo. Expected at most 'tableName' and 'schema' plus an optional options object.",
    );
  }
  for (const pos of prep.positionals) {
    if (typeof pos !== "string") {
      return { ...mergedOpts, tableName: pos };
    }
  }
  applyVtableStringPositionals(mergedOpts, prep.positionals as string[]);
  return mergedOpts;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.dropVirtualTable(...)` / `dropVtable(...)`
 * calls while gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides, `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminDropVirtualTableArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiVtableArgs(rawArgs);
  if ("earlyReturn" in prep) return prep.earlyReturn;
  const mergedOpts = mergePragmaOptionRecords(
    prep.records,
    VTABLE_STRING_CAMEL_KEYS,
    false,
  );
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
  applyVtableStringPositionals(mergedOpts, split.stringPositionals);
  assertDropIfExistsMatch(posIfExists, mergedOpts);

  if (
    posIfExists !== undefined &&
    !hasPopulatedKey(mergedOpts, VTABLE_IF_EXISTS_KEYS_SET, true)
  ) {
    defineProp(mergedOpts, "ifExists", posIfExists);
  }
  return mergedOpts;
}
