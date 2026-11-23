/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.integrityCheck` (`admin.check`) and `admin.optimize`
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import { normalizeSingleArgAdminIntrospection } from "../../single-arg/admin-introspection.js";
import {
  assertPositionalVsOptionsStrict,
  INTEGRITY_KNOWN_KEYS_SET,
  isDirtyAdminArgStrict,
  mergeIntegrityOptimizeOptionRecords,
  normalizeIntegrityOptimizeObjectRecord,
  OPTIMIZE_KNOWN_KEYS_SET,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  assertBoolMatch,
  assertMaxErrorsMatch,
  assignIfUnset,
  coerceMaxErrorsCmp,
  identifiersEqual,
  INTEGRITY_TABLE_KEYS,
  isDirtyMap,
  isIntPositional,
  isMapObj,
  isOptimizeBoolPositional,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  OPTIMIZE_TABLE_KEYS,
  resolveTargetSchemaPositionals,
  SCHEMA_KEYS,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";

/** True when targeting Code Mode `admin.integrityCheck` or its `admin.check` alias (never another group). */
export function isAdminIntegrityCheckMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.integrityCheck" || scopedKey === "admin.check") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "integrityCheck" || methodName === "check";
}

/** True when targeting Code Mode `admin.optimize` (never another group). */
export function isAdminOptimizeMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.optimize") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "optimize";
}

function unwrapSequenceSingleArg(
  items: readonly unknown[],
  rawContainer: unknown,
  methodName: string,
  scopedKey: string | undefined,
  isCheck: boolean,
): unknown {
  const primaryKey = isCheck ? "tableName" : "table";
  if (items.length === 0) {
    return {};
  }
  if (items.some((x) => x === undefined || x === null)) {
    return { [primaryKey]: rawContainer };
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    if (Array.isArray(first) || isSetObj(first)) {
      return { [primaryKey]: rawContainer };
    }
    return normalizeAdminIntegrityCheckOptimizeSingleArg(
      first,
      methodName,
      scopedKey,
    );
  }
  return isCheck
    ? normalizeAdminIntegrityCheckArgs(items)
    : normalizeAdminOptimizeArgs(items);
}

/**
 * Normalize single-argument Code Mode `admin.integrityCheck` / `admin.check` / `admin.optimize`
 * calls, preserving dirty containers/non-plain objects/snake_case collisions for schema rejection
 * while cleanly expanding valid Array/Set/Map containers.
 */
export function normalizeAdminIntegrityCheckOptimizeSingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
): unknown {
  const isCheck = isAdminIntegrityCheckMethod(methodName, scopedKey, "admin");
  const primaryKey = isCheck ? "tableName" : "table";
  const knownKeysSet = isCheck
    ? INTEGRITY_KNOWN_KEYS_SET
    : OPTIMIZE_KNOWN_KEYS_SET;

  if (arg === undefined) return undefined;
  if (arg === null) return { [primaryKey]: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return (
      normalizeSingleArgAdminIntrospection(arg, methodName, scopedKey, "admin") ?? {
        [primaryKey]: arg,
      }
    );
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { [primaryKey]: arg };
    }
    return unwrapSequenceSingleArg(arg, arg, methodName, scopedKey, isCheck);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { [primaryKey]: arg };
    }
    return unwrapSequenceSingleArg(
      Array.from(arg),
      arg,
      methodName,
      scopedKey,
      isCheck,
    );
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasDirtyAdminValue(arg, new WeakSet(), true, true)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizeIntegrityOptimizeObjectRecord(plainMap, knownKeysSet);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizeIntegrityOptimizeObjectRecord(arg, knownKeysSet)
      : arg;
  }
  return arg;
}

function partitionRecordsAndPositionals(items: readonly unknown[]): {
  records: Record<string, unknown>[];
  positionals: unknown[];
} {
  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of items) {
    if (isPlainArgRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }
  return { records, positionals };
}

function resolveMaxErrorsPositional(numericPositionals: readonly unknown[]): unknown {
  if (numericPositionals.length === 0) return undefined;
  const firstNum = coerceMaxErrorsCmp(numericPositionals[0]);
  for (let i = 1; i < numericPositionals.length; i++) {
    const otherNum = coerceMaxErrorsCmp(numericPositionals[i]);
    if (
      typeof firstNum !== "number" ||
      typeof otherNum !== "number" ||
      !Object.is(firstNum, otherNum)
    ) {
      throw new ValidationError(
        "Conflicting positional 'maxErrors' values: specify only one maxErrors or ensure they match",
      );
    }
  }
  return numericPositionals[0];
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.integrityCheck(...)` calls while
 * gating `(str, opts)` schema-first to `main`/`temp` and rejecting positional+options
 * overrides and `snake_case` collisions.
 */
export function normalizeAdminIntegrityCheckArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { tableName: raw };
    }
  }
  const definedArgs = rawArgs
    .map(unwrapCleanSlotStrict)
    .filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergeIntegrityOptimizeOptionRecords(
    records,
    INTEGRITY_KNOWN_KEYS_SET,
    [INTEGRITY_TABLE_KEYS, SCHEMA_KEYS],
    true,
  );

  if (positionals.length > 3) {
    throw new ValidationError(
      "Too many positional arguments for method: integrityCheck. Expected at most 3 positional arguments plus an optional options object.",
    );
  }

  const numericPositionals: unknown[] = [];
  const otherPositionals: unknown[] = [];
  for (const pos of positionals) {
    if (isIntPositional(pos)) {
      numericPositionals.push(pos);
    } else {
      otherPositionals.push(pos);
    }
  }
  if (otherPositionals.length > 2) {
    throw new ValidationError(
      "Too many positional target/schema arguments for method: integrityCheck. Expected at most 'tableName' and 'schema'.",
    );
  }

  const posMaxErrors = resolveMaxErrorsPositional(numericPositionals);
  const { posTarget: posTableName, posSchema } =
    resolveTargetSchemaPositionals(otherPositionals);

  assertPositionalVsOptionsStrict(
    "tableName",
    posTableName,
    mergedOpts,
    INTEGRITY_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertPositionalVsOptionsStrict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertMaxErrorsMatch(posMaxErrors, mergedOpts);

  assignIfUnset(mergedOpts, "tableName", posTableName, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
  assignIfUnset(mergedOpts, "maxErrors", posMaxErrors, false);
  return mergedOpts;
}

function classifyOptimizePositionals(rawPositionals: readonly unknown[]): {
  posReindex: unknown;
  posAnalyze: unknown;
  otherPositionals: unknown[];
} {
  let posReindex: unknown;
  let posAnalyze: unknown;
  let boolSlot = 0;
  const otherPositionals: unknown[] = [];

  for (let i = 0; i < rawPositionals.length; i++) {
    const pos = rawPositionals[i];
    if (pos === undefined || pos === null) {
      const hasLaterBool = rawPositionals
        .slice(i + 1)
        .some((later) => isOptimizeBoolPositional(later));
      if (boolSlot === 0 && hasLaterBool) {
        boolSlot = 1;
      }
      continue;
    }
    if (isOptimizeBoolPositional(pos)) {
      if (boolSlot === 0) {
        posReindex = pos;
        boolSlot = 1;
      } else if (boolSlot === 1) {
        posAnalyze = pos;
        boolSlot = 2;
      } else {
        throw new ValidationError(
          "Too many boolean positional arguments for method: optimize. Expected at most 'reindex' and 'analyze'.",
        );
      }
    } else {
      otherPositionals.push(pos);
    }
  }
  return { posReindex, posAnalyze, otherPositionals };
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.optimize(...)` calls while
 * gating `(str, opts)` schema-first to `main`/`temp` and rejecting positional+options
 * overrides and `snake_case` collisions.
 */
export function normalizeAdminOptimizeArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { table: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanSlotStrict);
  let startIdx = 0;
  while (
    startIdx < unwrapped.length &&
    (unwrapped[startIdx] === undefined || unwrapped[startIdx] === null)
  ) {
    startIdx++;
  }
  const activeArgs = unwrapped.slice(startIdx);
  if (activeArgs.every((a) => a === undefined || a === null)) {
    return {};
  }

  const { records, positionals: rawPositionals } =
    partitionRecordsAndPositionals(activeArgs);
  const mergedOpts = mergeIntegrityOptimizeOptionRecords(
    records,
    OPTIMIZE_KNOWN_KEYS_SET,
    [OPTIMIZE_TABLE_KEYS, SCHEMA_KEYS],
    false,
  );

  const definedCount = rawPositionals.filter(
    (a) => a !== undefined && a !== null,
  ).length;
  if (definedCount > 4) {
    throw new ValidationError(
      "Too many positional arguments for method: optimize. Expected at most 4 positional arguments plus an optional options object.",
    );
  }

  const { posReindex, posAnalyze, otherPositionals } =
    classifyOptimizePositionals(rawPositionals);
  if (otherPositionals.length > 2) {
    throw new ValidationError(
      "Too many positional table/schema arguments for method: optimize. Expected at most 'table' and 'schema'.",
    );
  }

  const { posTarget: posTable, posSchema } =
    resolveTargetSchemaPositionals(otherPositionals);

  assertPositionalVsOptionsStrict(
    "table",
    posTable,
    mergedOpts,
    OPTIMIZE_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertPositionalVsOptionsStrict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertBoolMatch("reindex", posReindex, mergedOpts);
  assertBoolMatch("analyze", posAnalyze, mergedOpts);

  assignIfUnset(mergedOpts, "table", posTable, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
  assignIfUnset(mergedOpts, "reindex", posReindex, false);
  assignIfUnset(mergedOpts, "analyze", posAnalyze, false);
  return mergedOpts;
}
