/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.vacuum`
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
  assertBoolMatch,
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
  SCHEMA_KEYS,
} from "./integrity-optimize-shared.js";
import {
  assertAliasGroupsConsistent,
  assertBlankPositionalDoesNotConflict,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  pragmaOptionValuesMatch,
  pruneRecordBlankStringGroups,
} from "./pragma-optimize-helpers.js";

const VACUUM_STRING_CAMEL_KEYS = new Set([
  "schema",
  "database",
  "db",
  "alias",
]);

const VACUUM_BOOL_KEYWORDS = new Set([
  "true",
  "false",
  "1",
  "0",
  "yes",
  "no",
  "on",
  "off",
]);

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const isVacuumBoolPositional = (val: unknown): boolean =>
  typeof val === "boolean" ||
  typeof val === "number" ||
  typeof val === "bigint" ||
  (typeof val === "string" &&
    VACUUM_BOOL_KEYWORDS.has(
      stripBalancedOuterQuotes(val.trim()).toLowerCase(),
    ));

/** True when targeting Code Mode `admin.vacuum` (never sibling/custom groups). */
export function isAdminVacuumMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") return false;
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) return false;
  return methodName === "vacuum" || scopedKey === "admin.vacuum";
}

const unwrapVacuumSequence = (items: readonly unknown[]): unknown => {
  if (
    items.some(
      (x) =>
        x === undefined ||
        x === null ||
        Array.isArray(x) ||
        isSetObj(x),
    )
  ) {
    return { schema: items };
  }
  if (items.length === 0) return {};
  if (items.length === 1) {
    return normalizeAdminVacuumSingleArg(items[0]);
  }
  return normalizeAdminVacuumArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.vacuum` calls while preserving
 * dirty/sparse/cyclic containers, non-plain prototypes, Symbols, and forbidden own keys
 * for clean schema rejection.
 */
export function normalizeAdminVacuumSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { schema: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (isVacuumBoolPositional(arg)) {
    return { analyze: arg };
  }
  if (typeof arg === "string") {
    return { schema: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { schema: arg };
    }
    return unwrapVacuumSequence(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { schema: arg };
    }
    return unwrapVacuumSequence(Array.from(arg));
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasForbiddenAdminOwnKeys(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizePragmaObjectArg(plainMap, VACUUM_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg) &&
      !hasForbiddenAdminOwnKeys(arg) &&
      !hasDirtyAdminValue(arg, new WeakSet(), true, true)
      ? normalizePragmaObjectArg(arg, VACUUM_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

function mergeVacuumOptionRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, VACUUM_STRING_CAMEL_KEYS);
    pruneRecordBlankStringGroups(normalized, [SCHEMA_KEYS]);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (
        !Object.hasOwn(merged, k) ||
        merged[k] === undefined ||
        merged[k] === null
      ) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (VACUUM_STRING_CAMEL_KEYS.has(k)) {
        if (
          !pragmaOptionValuesMatch(
            k,
            merged[k],
            v,
            VACUUM_STRING_CAMEL_KEYS,
            false,
          )
        ) {
          throw new ValidationError(
            `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
          );
        }
        continue;
      }
      if (k === "analyze") {
        const prevBool = coerceOptimizeBoolCmp(merged[k]);
        const nextBool = coerceOptimizeBoolCmp(v);
        if (
          typeof prevBool !== "boolean" ||
          typeof nextBool !== "boolean" ||
          prevBool !== nextBool
        ) {
          throw new ValidationError(
            "Conflicting options 'analyze' values: specify only one analyze or ensure they match",
          );
        }
        continue;
      }
      if (!Object.is(merged[k], v)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }
  assertAliasGroupsConsistent(
    merged,
    [SCHEMA_KEYS],
    VACUUM_STRING_CAMEL_KEYS,
    false,
  );
  return merged;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.vacuum(...)` calls while rejecting
 * conflicting positional/options overrides, blank overrides, excess positionals,
 * dirty containers, and non-plain objects.
 */
export function normalizeAdminVacuumArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { schema: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanSlotStrict);
  for (const item of unwrapped) {
    if (isDirtyAdminArgStrict(item)) {
      return { schema: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergeVacuumOptionRecords(records);

  if (positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: vacuum. Expected at most 'schema' and 'analyze' plus an optional options object.",
    );
  }

  const boolPositionals: unknown[] = [];
  const schemaPositionals: string[] = [];
  for (const pos of positionals) {
    if (
      typeof pos !== "string" &&
      typeof pos !== "number" &&
      typeof pos !== "bigint" &&
      typeof pos !== "boolean"
    ) {
      return { ...mergedOpts, schema: pos };
    }
    if (isVacuumBoolPositional(pos)) {
      boolPositionals.push(pos);
    } else if (typeof pos === "string") {
      schemaPositionals.push(pos);
    }
  }

  if (boolPositionals.length > 1) {
    throw new ValidationError(
      "Too many boolean positional arguments for method: vacuum. Expected at most 'analyze'.",
    );
  }
  if (schemaPositionals.length > 1) {
    throw new ValidationError(
      "Too many string positional arguments for method: vacuum. Expected at most 'schema'.",
    );
  }

  const posSchema = schemaPositionals[0];
  const posAnalyze = boolPositionals[0];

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
  assertBoolMatch("analyze", posAnalyze, mergedOpts);

  assignIfUnset(mergedOpts, "schema", posSchema, false);
  if (
    posAnalyze !== undefined &&
    (mergedOpts["analyze"] === undefined || mergedOpts["analyze"] === null)
  ) {
    defineProp(mergedOpts, "analyze", posAnalyze);
  }
  return mergedOpts;
}
