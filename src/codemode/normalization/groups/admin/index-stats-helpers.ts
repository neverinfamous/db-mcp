/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.indexStats` and `admin.pragmaDatabaseList` (`admin.databaseList`)
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import { normalizeSingleArgAdminIntrospection } from "../../single-arg/admin-introspection.js";
import {
  assertStringGroupMatch,
  assignIfUnset,
  coerceOptimizeBoolCmp,
  defineProp,
  identifiersEqual,
  isBlankLiteral,
  isDirtyContainerOrSparse,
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

const INDEX_STATS_TABLE_KEYS = new Set([
  "table", "tableName", "table_name", "tbl", "target", "name",
]);
const INDEX_STATS_STRING_CAMEL_KEYS = new Set([
  "table", "tableName", "tbl", "target", "name", "schema", "database", "db", "alias",
]);
const INDEX_STATS_EXCLUDE_BOOL_KEYS = [
  "excludeSystemIndexes", "excludeSystem", "exclude_system", "exclude_system_indexes",
] as const;
const INDEX_STATS_INCLUDE_BOOL_KEYS = [
  "includeSystemIndexes", "include_system_indexes", "includeSystem", "include_system",
] as const;
const INDEX_STATS_EXCLUDE_BOOL_SET = new Set<string>(INDEX_STATS_EXCLUDE_BOOL_KEYS);
const INDEX_STATS_INCLUDE_BOOL_SET = new Set<string>(INDEX_STATS_INCLUDE_BOOL_KEYS);

/** True when targeting Code Mode `admin.indexStats` (distinct from `performance.indexHitRate`). */
export function isAdminIndexStatsMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return methodName === "indexStats" || scopedKey === "admin.indexStats";
}

/** True when targeting Code Mode `admin.pragmaDatabaseList` or its `admin.databaseList` alias. */
export function isAdminPragmaDatabaseListMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "pragmaDatabaseList" ||
    methodName === "databaseList" ||
    scopedKey === "admin.pragmaDatabaseList" ||
    scopedKey === "admin.databaseList"
  );
}

/**
 * Normalize single-argument Code Mode `admin.pragmaDatabaseList` / `admin.databaseList` calls.
 * Preserves non-plain objects, containers, Symbols, and forbidden own keys for schema rejection
 * while allowing `undefined` (mapped to `{}`) and clean `{}` objects.
 */
export function normalizeAdminPragmaDatabaseListSingleArg(
  arg: unknown,
  methodName: string,
): unknown {
  if (arg === undefined) {
    return undefined;
  }
  if (arg === null) {
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }
  return arg;
}

const stripOuterQuotesAndTrim = (val: string): string => {
  const t = val.trim();
  const q = t.slice(0, 1);
  if (
    t.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    t.endsWith(q) &&
    !t.slice(1, -1).includes(q)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

const isIndexStatsBoolPositional = (val: unknown): boolean =>
  typeof val === "boolean" ||
  val === 1 ||
  val === 0 ||
  val === 1n ||
  val === 0n ||
  (typeof val === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      stripOuterQuotesAndTrim(val).toLowerCase(),
    ));

/**
 * Normalize an options object for `admin.indexStats` in key-order-independent fashion,
 * preserving conflicting `snake_case` values (including quoted-empty strings and blank booleans)
 * while folding nullish/unquoted-blank string fallbacks.
 */
export function normalizeIndexStatsObjectArg(
  arg: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];

  for (const [key, value] of Object.entries(arg)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (key === camelKey) {
      defineProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const existing = normalized[camelKey];
    const isStrField = INDEX_STATS_STRING_CAMEL_KEYS.has(camelKey);
    const isSkippable =
      value === undefined ||
      value === null ||
      (isStrField && isBlankLiteral(value));
    const existingSkippable =
      existing === undefined ||
      existing === null ||
      (isStrField && isBlankLiteral(existing));

    if (existingSkippable && !isSkippable) {
      defineProp(normalized, camelKey, value);
    } else if (existing === undefined) {
      defineProp(normalized, camelKey, value);
    } else if (!isSkippable && !Object.is(existing, value)) {
      defineProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

const isDirtyOrNonPlainArg = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isSetObj(val) || isMapObj(val)) {
    return isDirtyContainerOrSparse(val);
  }
  return !isPlainArgRecord(val);
};

const unwrapIndexStatsSequence = (
  items: readonly unknown[],
  methodName: string,
  scopedKey: string | undefined,
): unknown => {
  if (items.length === 0) return {};
  if (items.length === 1) {
    return items[0] === undefined
      ? {}
      : normalizeAdminIndexStatsSingleArg(items[0], methodName, scopedKey);
  }
  return normalizeAdminIndexStatsArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.indexStats` calls while preserving
 * dirty containers, sparse arrays, non-plain prototypes, forbidden own keys, and
 * `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminIndexStatsSingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { table: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return (
      normalizeSingleArgAdminIntrospection(arg, methodName, scopedKey, "admin") ?? {
        table: arg,
      }
    );
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { table: arg };
    }
    return unwrapIndexStatsSequence(arg, methodName, scopedKey);
  }
  if (isSetObj(arg)) {
    if (hasExtraContainerProperties(arg, false) || hasForbiddenAdminOwnKeys(arg)) {
      return { table: arg };
    }
    return unwrapIndexStatsSequence(Array.from(arg), methodName, scopedKey);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizeIndexStatsObjectArg(plainMap);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg) ? normalizeIndexStatsObjectArg(arg) : arg;
  }
  return arg;
}

function mergeIndexStatsOptionRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeIndexStatsObjectArg(rec);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (!(k in merged) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      const isStrField = INDEX_STATS_STRING_CAMEL_KEYS.has(k);
      if (isStrField) {
        if (v !== null && !isBlankLiteral(v) && !Object.is(merged[k], v)) {
          if (isBlankLiteral(merged[k])) {
            defineProp(merged, k, v);
          } else {
            throw new ValidationError(
              `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
            );
          }
        }
      } else if (v !== null && !Object.is(merged[k], v)) {
        const prevBool = coerceOptimizeBoolCmp(merged[k]);
        const nextBool = coerceOptimizeBoolCmp(v);
        if (
          typeof prevBool !== "boolean" ||
          typeof nextBool !== "boolean" ||
          prevBool !== nextBool
        ) {
          throw new ValidationError(
            `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
          );
        }
      }
    }
  }
  return merged;
}

function assertIndexStatsBoolMatch(
  posVal: unknown,
  opts: Record<string, unknown>,
): void {
  if (posVal === undefined || posVal === null) {
    return;
  }
  const posBool = coerceOptimizeBoolCmp(posVal);
  if (typeof posBool !== "boolean") {
    return;
  }
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (optVal === undefined || optVal === null) {
      continue;
    }
    const isExclude = INDEX_STATS_EXCLUDE_BOOL_SET.has(optKey);
    const isInclude = INDEX_STATS_INCLUDE_BOOL_SET.has(optKey);
    if (!isExclude && !isInclude) {
      continue;
    }
    const optBool = coerceOptimizeBoolCmp(optVal);
    if (typeof optBool !== "boolean") {
      throw new ValidationError(
        `Invalid or conflicting positional and options 'excludeSystemIndexes' values: specify only one valid setting or ensure they match`,
      );
    }
    const effectiveExclude = isInclude ? !optBool : optBool;
    if (effectiveExclude !== posBool) {
      throw new ValidationError(
        "Conflicting positional and options 'excludeSystemIndexes' values: specify only one excludeSystemIndexes or ensure they match",
      );
    }
  }
}

function hasAnyPopulatedBoolOption(opts: Record<string, unknown>): boolean {
  for (const k of [
    ...INDEX_STATS_EXCLUDE_BOOL_KEYS,
    ...INDEX_STATS_INCLUDE_BOOL_KEYS,
  ]) {
    if (opts[k] !== undefined && opts[k] !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.indexStats(...)` calls while
 * gating `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting
 * positional/options overrides (including inverted `includeSystem*` aliases),
 * and preserving `snake_case`/dirty container rejections.
 */
export function normalizeAdminIndexStatsArgs(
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

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of definedArgs) {
    if (isPlainArgRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }
  const mergedOpts = mergeIndexStatsOptionRecords(records);

  if (positionals.length > 3) {
    throw new ValidationError(
      "Too many positional arguments for method: indexStats. Expected at most 3 positional arguments plus an optional options object.",
    );
  }

  const boolPositionals: unknown[] = [];
  const otherPositionals: unknown[] = [];
  for (const pos of positionals) {
    if (isIndexStatsBoolPositional(pos)) boolPositionals.push(pos);
    else otherPositionals.push(pos);
  }
  if (boolPositionals.length > 1) {
    throw new ValidationError(
      "Too many boolean positional arguments for method: indexStats. Expected at most 'excludeSystemIndexes'.",
    );
  }
  if (otherPositionals.length > 2) {
    throw new ValidationError(
      "Too many positional table/schema arguments for method: indexStats. Expected at most 'table' and 'schema'.",
    );
  }
  const nonStrOther = otherPositionals.find((o) => typeof o !== "string");
  if (nonStrOther !== undefined) return { ...mergedOpts, table: nonStrOther };

  const posBool = boolPositionals[0];
  const { posTarget: posTable, posSchema } = resolveTargetSchemaPositionals(otherPositionals);

  assertStringGroupMatch("table", posTable, mergedOpts, INDEX_STATS_TABLE_KEYS, valuesTrimEqual);
  assertStringGroupMatch("schema", posSchema, mergedOpts, SCHEMA_KEYS, identifiersEqual);
  assertIndexStatsBoolMatch(posBool, mergedOpts);

  assignIfUnset(mergedOpts, "table", posTable, true);
  assignIfUnset(mergedOpts, "schema", posSchema, true);
  if (posBool !== undefined && !hasAnyPopulatedBoolOption(mergedOpts)) {
    const coercedBool = coerceOptimizeBoolCmp(posBool);
    defineProp(
      mergedOpts,
      "excludeSystemIndexes",
      typeof coercedBool === "boolean" ? coercedBool : posBool,
    );
  }
  return mergedOpts;
}
