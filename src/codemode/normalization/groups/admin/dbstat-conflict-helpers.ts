/**
 * Conflict-Assertion & Record-Merging Helpers for Code Mode `admin.dbstat`
 */

import { coerceDbStatLimit } from "../../../../adapters/sqlite/schemas/virtual/dbstat-preprocess.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  coerceOptimizeBoolCmp,
  defineProp,
  SCHEMA_KEYS,
} from "./integrity-optimize-shared.js";
import {
  assertAliasGroupsConsistent,
  hasPopulatedKey,
  normalizePragmaObjectArg,
  pragmaOptionValuesMatch,
  pruneRecordBlankStringGroups,
} from "./pragma-optimize-helpers.js";

export const DBSTAT_TABLE_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
]);

export const DBSTAT_STRING_CAMEL_KEYS = new Set([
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

export const DBSTAT_SUMMARIZE_KEYS = new Set([
  "summarize",
  "summary",
  "aggregate",
  "group",
]);

export const DBSTAT_LIMIT_KEYS = new Set([
  "limit",
  "maxRows",
  "max_rows",
  "max",
  "maxResults",
  "max_results",
]);

const DBSTAT_EXCLUDE_BOOL_KEYS = new Set([
  "excludeSystemTables",
  "excludeSystem",
  "exclude_system_tables",
  "exclude_system",
]);

const DBSTAT_INCLUDE_BOOL_KEYS = new Set([
  "includeSystemTables",
  "include_system_tables",
  "includeSystem",
  "include_system",
]);

const DBSTAT_ALL_BOOL_KEYS = new Set([
  ...DBSTAT_SUMMARIZE_KEYS,
  ...DBSTAT_EXCLUDE_BOOL_KEYS,
  ...DBSTAT_INCLUDE_BOOL_KEYS,
]);

/** Merge multiple plain `dbstat` options records, pruning single-record blank siblings and rejecting cross-record conflicts. */
export function mergeDbstatOptionRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const stringGroups = [DBSTAT_TABLE_KEYS, SCHEMA_KEYS];
  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, DBSTAT_STRING_CAMEL_KEYS);
    pruneRecordBlankStringGroups(normalized, stringGroups);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (!Object.hasOwn(merged, k) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      mergeSingleDbstatOption(merged, k, v);
    }
  }
  assertAliasGroupsConsistent(
    merged,
    stringGroups,
    DBSTAT_STRING_CAMEL_KEYS,
    false,
  );
  return merged;
}

function mergeSingleDbstatOption(
  merged: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  if (DBSTAT_STRING_CAMEL_KEYS.has(key)) {
    if (
      !pragmaOptionValuesMatch(
        key,
        merged[key],
        val,
        DBSTAT_STRING_CAMEL_KEYS,
        false,
      )
    ) {
      throw new ValidationError(
        `Conflicting options '${key}' values: specify only one ${key} or ensure they match`,
      );
    }
    return;
  }
  if (DBSTAT_LIMIT_KEYS.has(key)) {
    const prev = coerceDbStatLimit(merged[key]);
    const next = coerceDbStatLimit(val);
    if (
      typeof prev !== "number" ||
      typeof next !== "number" ||
      !Object.is(prev, next)
    ) {
      throw new ValidationError(
        `Conflicting options '${key}' values: specify only one ${key} or ensure they match`,
      );
    }
    return;
  }
  if (DBSTAT_ALL_BOOL_KEYS.has(key)) {
    const prev = coerceOptimizeBoolCmp(merged[key]);
    const next = coerceOptimizeBoolCmp(val);
    if (
      typeof prev !== "boolean" ||
      typeof next !== "boolean" ||
      prev !== next
    ) {
      throw new ValidationError(
        `Conflicting options '${key}' values: specify only one ${key} or ensure they match`,
      );
    }
    return;
  }
  if (!Object.is(merged[key], val)) {
    throw new ValidationError(
      `Conflicting options '${key}' values: specify only one ${key} or ensure they match`,
    );
  }
}

/** Reject conflicting positional and options `limit` values for `admin.dbstat`. */
export function assertDbstatLimitMatch(
  posLimit: unknown,
  opts: Record<string, unknown>,
): void {
  if (posLimit === undefined || posLimit === null) return;
  const posNum = coerceDbStatLimit(posLimit);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !DBSTAT_LIMIT_KEYS.has(optKey) ||
      optVal === undefined ||
      optVal === null
    ) {
      continue;
    }
    const optNum = coerceDbStatLimit(optVal);
    if (
      typeof posNum !== "number" ||
      typeof optNum !== "number" ||
      !Number.isFinite(posNum) ||
      !Number.isFinite(optNum) ||
      !Object.is(posNum, optNum)
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'limit' values: specify only one limit or ensure they match",
      );
    }
  }
}

/** Reject conflicting positional and options `summarize` values for `admin.dbstat`. */
export function assertDbstatSummarizeMatch(
  posSummarize: unknown,
  opts: Record<string, unknown>,
): void {
  if (posSummarize === undefined || posSummarize === null) return;
  const posBool = coerceOptimizeBoolCmp(posSummarize);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !DBSTAT_SUMMARIZE_KEYS.has(optKey) ||
      optVal === undefined ||
      optVal === null
    ) {
      continue;
    }
    const optBool = coerceOptimizeBoolCmp(optVal);
    if (
      typeof posBool !== "boolean" ||
      typeof optBool !== "boolean" ||
      posBool !== optBool
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'summarize' values: specify only one summarize or ensure they match",
      );
    }
  }
}

/** Reject conflicting positional `excludeSystemTables` and options system-table flags. */
export function assertDbstatSystemMatch(
  posExclude: unknown,
  opts: Record<string, unknown>,
): void {
  if (posExclude === undefined || posExclude === null) return;
  const posBool = coerceOptimizeBoolCmp(posExclude);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (optVal === undefined || optVal === null) continue;
    const isExclude = DBSTAT_EXCLUDE_BOOL_KEYS.has(optKey);
    const isInclude = DBSTAT_INCLUDE_BOOL_KEYS.has(optKey);
    if (!isExclude && !isInclude) continue;
    const optBool = coerceOptimizeBoolCmp(optVal);
    if (typeof posBool !== "boolean" || typeof optBool !== "boolean") {
      throw new ValidationError(
        "Invalid or conflicting positional and options 'excludeSystemTables' values: specify only one valid setting or ensure they match",
      );
    }
    const effectiveExclude = isInclude ? !optBool : optBool;
    if (effectiveExclude !== posBool) {
      throw new ValidationError(
        "Conflicting positional and options 'excludeSystemTables' values: specify only one excludeSystemTables or ensure they match",
      );
    }
  }
}

/** Return true when `excludeSystem*` or `includeSystem*` options are populated. */
export function hasAnyPopulatedDbstatSystemOption(
  opts: Record<string, unknown>,
): boolean {
  return (
    hasPopulatedKey(opts, DBSTAT_EXCLUDE_BOOL_KEYS, true) ||
    hasPopulatedKey(opts, DBSTAT_INCLUDE_BOOL_KEYS, true)
  );
}
