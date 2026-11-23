/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.indexStats` and `admin.pragmaDatabaseList` (`admin.databaseList`)
 */

import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import { normalizeSingleArgAdminIntrospection } from "../../single-arg/admin-introspection.js";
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

/** True when targeting Code Mode `admin.indexStats` (never another group). */
export function isAdminIndexStatsMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.indexStats") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "indexStats";
}

/** True when targeting Code Mode `admin.pragmaDatabaseList` or `admin.databaseList` (never another group). */
export function isAdminPragmaDatabaseListMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (
    scopedKey === "admin.pragmaDatabaseList" ||
    scopedKey === "admin.databaseList"
  ) {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "pragmaDatabaseList" || methodName === "databaseList";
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
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(key)) {
      continue;
    }
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_ADMIN_OWN_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey) {
      defineProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const hasExisting = Object.hasOwn(normalized, camelKey);
    const existing = hasExisting ? normalized[camelKey] : undefined;
    const isStrField = INDEX_STATS_STRING_CAMEL_KEYS.has(camelKey);
    const isSkippable =
      value === undefined ||
      value === null ||
      (isStrField && isUnquotedBlankScalar(value));
    const existingSkippable =
      existing === undefined ||
      existing === null ||
      (isStrField && isUnquotedBlankScalar(existing));

    if (!hasExisting || existing === undefined) {
      defineProp(normalized, camelKey, value);
    } else if (existingSkippable && !isSkippable) {
      defineProp(normalized, camelKey, value);
    } else if (!isSkippable && !Object.is(existing, value)) {
      defineProp(normalized, rawKey, value);
    }
  }

  return normalized;
}

const unwrapIndexStatsSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  methodName: string,
  scopedKey: string | undefined,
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
    return normalizeAdminIndexStatsSingleArg(first, methodName, scopedKey);
  }
  return normalizeAdminIndexStatsArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.indexStats` calls while preserving
 * dirty/cyclic/nested/nullish containers, sparse arrays, non-plain prototypes,
 * forbidden own keys, and `snake_case` collisions for clean validation rejection.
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
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { table: arg };
    }
    return unwrapIndexStatsSequence(arg, arg, methodName, scopedKey);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { table: arg };
    }
    return unwrapIndexStatsSequence(Array.from(arg), arg, methodName, scopedKey);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasDirtyAdminValue(arg, new WeakSet(), true, true)) {
      return arg;
    }
    return normalizeIndexStatsObjectArg(mapToSafePlainObject(arg));
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg) ? normalizeIndexStatsObjectArg(arg) : arg;
  }
  return arg;
}

const pruneRecordBlankStringGroups = (rec: Record<string, unknown>): void => {
  for (const group of [INDEX_STATS_TABLE_KEYS, SCHEMA_KEYS]) {
    let hasNonBlank = false;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v !== undefined && v !== null && !isUnquotedBlankScalar(v)) {
        if (typeof v === "string" || Array.isArray(v) || isSetObj(v)) {
          hasNonBlank = true;
          break;
        }
      }
    }
    if (!hasNonBlank) continue;
    for (const k of group) {
      if (!Object.hasOwn(rec, k)) continue;
      const v = rec[k];
      if (v === null || v === undefined || isUnquotedBlankScalar(v)) {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
};

const assertNoCrossRecordBlankConflict = (
  merged: Record<string, unknown>,
  incoming: Record<string, unknown>,
): void => {
  for (const group of [INDEX_STATS_TABLE_KEYS, SCHEMA_KEYS]) {
    let mergedHasAny = false;
    let mergedHasBlank = false;
    for (const [mk, mv] of Object.entries(merged)) {
      if (!group.has(mk) || mv === undefined || mv === null) continue;
      mergedHasAny = true;
      if (isUnquotedBlankScalar(mv)) mergedHasBlank = true;
    }
    if (!mergedHasAny) continue;
    for (const [ik, iv] of Object.entries(incoming)) {
      if (!group.has(ik) || iv === undefined || iv === null) continue;
      if (mergedHasBlank || isUnquotedBlankScalar(iv)) {
        throw new ValidationError(
          `Conflicting options '${ik}' values: blank alias override is not permitted across options objects`,
        );
      }
    }
  }
};

const indexStatsOptionValuesMatch = (
  key: string,
  a: unknown,
  b: unknown,
): boolean => {
  if (Object.is(a, b)) return true;
  if (SCHEMA_KEYS.has(key)) return identifiersEqual(a, b);
  if (INDEX_STATS_TABLE_KEYS.has(key)) return valuesTrimEqual(a, b);
  if (
    INDEX_STATS_EXCLUDE_BOOL_SET.has(key) ||
    INDEX_STATS_INCLUDE_BOOL_SET.has(key)
  ) {
    const ba = coerceOptimizeBoolCmp(a);
    const bb = coerceOptimizeBoolCmp(b);
    return typeof ba === "boolean" && typeof bb === "boolean" && ba === bb;
  }
  return false;
};

function mergeIndexStatsOptionRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeIndexStatsObjectArg(rec);
    pruneRecordBlankStringGroups(normalized);
    assertNoCrossRecordBlankConflict(merged, normalized);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!indexStatsOptionValuesMatch(k, existing, v)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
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

  assertPositionalVsOptionsStrict("table", posTable, mergedOpts, INDEX_STATS_TABLE_KEYS, valuesTrimEqual);
  assertPositionalVsOptionsStrict("schema", posSchema, mergedOpts, SCHEMA_KEYS, identifiersEqual);
  assertIndexStatsBoolMatch(posBool, mergedOpts);

  assignIfUnset(mergedOpts, "table", posTable, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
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
