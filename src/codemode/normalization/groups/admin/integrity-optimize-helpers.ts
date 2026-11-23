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
import { normalizeVacuumDumpObjectArg } from "./csv-attach-helpers.js";
import {
  assertBoolMatch,
  assertMaxErrorsMatch,
  assertStringGroupMatch,
  assignIfUnset,
  coerceMaxErrorsCmp,
  identifiersEqual,
  INTEGRITY_TABLE_KEYS,
  isDirtyContainerOrSparse,
  isDirtyMap,
  isIntPositional,
  isMapObj,
  isOptimizeBoolPositional,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  mergeOptionRecords,
  OPTIMIZE_TABLE_KEYS,
  resolveTargetSchemaPositionals,
  SCHEMA_KEYS,
  unwrapCleanArg,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";

/** True when targeting Code Mode `admin.integrityCheck` or its `admin.check` alias. */
export function isAdminIntegrityCheckMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "integrityCheck" ||
    methodName === "check" ||
    scopedKey === "admin.integrityCheck" ||
    scopedKey === "admin.check"
  );
}

/** True when targeting Code Mode `admin.optimize`. */
export function isAdminOptimizeMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return methodName === "optimize" || scopedKey === "admin.optimize";
}

function unwrapSequenceSingleArg(
  items: readonly unknown[],
  methodName: string,
  scopedKey: string | undefined,
  isCheck: boolean,
): unknown {
  if (items.length === 0) {
    return {};
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    return first === undefined
      ? {}
      : normalizeAdminIntegrityCheckOptimizeSingleArg(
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
  const isCheck = isAdminIntegrityCheckMethod(methodName, scopedKey);
  const primaryKey = isCheck ? "tableName" : "table";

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
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { [primaryKey]: arg };
    }
    return unwrapSequenceSingleArg(arg, methodName, scopedKey, isCheck);
  }
  if (isSetObj(arg)) {
    if (hasExtraContainerProperties(arg, false) || hasForbiddenAdminOwnKeys(arg)) {
      return { [primaryKey]: arg };
    }
    return unwrapSequenceSingleArg(Array.from(arg), methodName, scopedKey, isCheck);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizeVacuumDumpObjectArg(plainMap);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg) ? normalizeVacuumDumpObjectArg(arg) : arg;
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
    if (isDirtyContainerOrSparse(raw)) {
      return { tableName: raw };
    }
  }
  const definedArgs = rawArgs
    .map(unwrapCleanArg)
    .filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergeOptionRecords(records);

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

  assertStringGroupMatch(
    "tableName",
    posTableName,
    mergedOpts,
    INTEGRITY_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertMaxErrorsMatch(posMaxErrors, mergedOpts);

  assignIfUnset(mergedOpts, "tableName", posTableName, true);
  assignIfUnset(mergedOpts, "schema", posSchema, true);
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
    if (isDirtyContainerOrSparse(raw)) {
      return { table: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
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
  const mergedOpts = mergeOptionRecords(records);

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

  assertStringGroupMatch(
    "table",
    posTable,
    mergedOpts,
    OPTIMIZE_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertBoolMatch("reindex", posReindex, mergedOpts);
  assertBoolMatch("analyze", posAnalyze, mergedOpts);

  assignIfUnset(mergedOpts, "table", posTable, true);
  assignIfUnset(mergedOpts, "schema", posSchema, true);
  assignIfUnset(mergedOpts, "reindex", posReindex, false);
  assignIfUnset(mergedOpts, "analyze", posAnalyze, false);
  return mergedOpts;
}
