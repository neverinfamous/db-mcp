/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.dbstat`
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  assertDbstatLimitMatch,
  assertDbstatSummarizeMatch,
  assertDbstatSystemMatch,
  DBSTAT_LIMIT_KEYS,
  DBSTAT_STRING_CAMEL_KEYS,
  DBSTAT_SUMMARIZE_KEYS,
  DBSTAT_TABLE_KEYS,
  hasAnyPopulatedDbstatSystemOption,
  mergeDbstatOptionRecords,
} from "./dbstat-conflict-helpers.js";
import {
  assertPositionalVsOptionsStrict,
  isDirtyAdminArgStrict,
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

/** True when targeting Code Mode `admin.dbstat` (never another group). */
export function isAdminDbstatMethod(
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
  return methodName === "dbstat" || scopedKey === "admin.dbstat";
}

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const cleanSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

const isStrictBoolStr = (val: string): boolean =>
  ["true", "false"].includes(stripBalancedOuterQuotes(val.trim()).toLowerCase());

const isDecimalIntStr = (val: string): boolean => {
  const stripped = stripBalancedOuterQuotes(val.trim());
  return stripped !== "" && !isStrictBoolStr(val) && /^-?\d+$/.test(stripped);
};

const isBinaryBoolVal = (val: unknown): boolean =>
  val === 0 ||
  val === 1 ||
  val === 0n ||
  val === 1n ||
  (typeof val === "string" &&
    ["0", "1"].includes(stripBalancedOuterQuotes(val.trim())));

const unwrapDbstatSequence = (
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
    return normalizeAdminDbstatSingleArg(first);
  }
  return normalizeAdminDbstatArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.dbstat` calls while preserving dirty/sparse/
 * nullish/nested/cyclic containers, non-plain prototypes, Symbols, forbidden own keys,
 * and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminDbstatSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { table: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (typeof arg === "boolean") return { summarize: arg };
  if (typeof arg === "number" || typeof arg === "bigint") {
    return { limit: arg };
  }
  if (typeof arg === "string") {
    if (isStrictBoolStr(arg)) return { summarize: arg };
    if (isDecimalIntStr(arg)) return { limit: arg };
    if (["main", "temp"].includes(cleanSchemaToken(arg).toLowerCase())) {
      return { schema: arg };
    }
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
    return unwrapDbstatSequence(arg, arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { table: arg };
    }
    return unwrapDbstatSequence(Array.from(arg), arg);
  }
  if (isMapObj(arg)) {
    if (
      isDirtyMap(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizePragmaObjectArg(plainMap, DBSTAT_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, DBSTAT_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

function classifyDbstatPositionals(positionals: readonly unknown[]): {
  boolPositionals: unknown[];
  limitPositionals: unknown[];
  stringPositionals: string[];
} {
  const numericLikeArgs = positionals.filter(
    (a) =>
      typeof a === "number" ||
      typeof a === "bigint" ||
      (typeof a === "string" && isDecimalIntStr(a)),
  );
  const boolPositionals: unknown[] = [];
  const limitPositionals: unknown[] = [];
  const stringPositionals: string[] = [];

  for (const arg of positionals) {
    if (
      typeof arg === "boolean" ||
      (typeof arg === "string" && isStrictBoolStr(arg)) ||
      (isBinaryBoolVal(arg) &&
        (limitPositionals.length >= 1 ||
          (boolPositionals.length === 0 && numericLikeArgs.length >= 2)))
    ) {
      boolPositionals.push(arg);
    } else if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" && isDecimalIntStr(arg))
    ) {
      limitPositionals.push(arg);
    } else if (typeof arg === "string") {
      stringPositionals.push(arg);
    }
  }

  if (boolPositionals.length > 2) {
    throw new ValidationError(
      "Too many boolean positional arguments for method: dbstat. Expected at most 'summarize' and 'excludeSystemTables'.",
    );
  }
  if (limitPositionals.length > 1) {
    throw new ValidationError(
      "Too many numeric positional arguments for method: dbstat. Expected at most 'limit'.",
    );
  }
  if (stringPositionals.length > 2) {
    throw new ValidationError(
      "Too many string positional arguments for method: dbstat. Expected at most 'table' and 'schema'.",
    );
  }
  return { boolPositionals, limitPositionals, stringPositionals };
}

const applyDbstatResolvedPositionals = (
  positionals: readonly (string | number | bigint | boolean)[],
  mergedOpts: Record<string, unknown>,
): Record<string, unknown> => {
  const { boolPositionals, limitPositionals, stringPositionals } =
    classifyDbstatPositionals(positionals);
  const posSummarize = boolPositionals[0];
  const posExclude = boolPositionals[1];
  const posLimit = limitPositionals[0];
  const { posTarget: posTable, posSchema } =
    resolveTargetSchemaPositionals(stringPositionals);

  assertPositionalVsOptionsStrict(
    "table",
    posTable,
    mergedOpts,
    DBSTAT_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertBlankPositionalDoesNotConflict(
    "table",
    posTable,
    mergedOpts,
    DBSTAT_TABLE_KEYS,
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
  assertDbstatLimitMatch(posLimit, mergedOpts);
  assertDbstatSummarizeMatch(posSummarize, mergedOpts);
  assertDbstatSystemMatch(posExclude, mergedOpts);

  assignIfUnset(mergedOpts, "table", posTable, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
  if (
    posLimit !== undefined &&
    !hasPopulatedKey(mergedOpts, DBSTAT_LIMIT_KEYS, true)
  ) {
    defineProp(mergedOpts, "limit", posLimit);
  }
  if (
    posSummarize !== undefined &&
    !hasPopulatedKey(mergedOpts, DBSTAT_SUMMARIZE_KEYS, true)
  ) {
    const coercedSum = coerceOptimizeBoolCmp(posSummarize);
    defineProp(
      mergedOpts,
      "summarize",
      typeof coercedSum === "boolean" ? coercedSum : posSummarize,
    );
  }
  if (
    posExclude !== undefined &&
    !hasAnyPopulatedDbstatSystemOption(mergedOpts)
  ) {
    const coercedExcl = coerceOptimizeBoolCmp(posExclude);
    defineProp(
      mergedOpts,
      "excludeSystemTables",
      typeof coercedExcl === "boolean" ? coercedExcl : posExclude,
    );
  }
  return mergedOpts;
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.dbstat(...)` calls while gating
 * `(str, opts)` schema-first to `main`/`temp`, rejecting conflicting positional/options
 * overrides (including inverted `includeSystem*` aliases), excess positionals,
 * `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminDbstatArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) return { table: raw };
  }
  const definedArgs = rawArgs
    .map(unwrapCleanSlotStrict)
    .filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) return {};

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergeDbstatOptionRecords(records);

  if (positionals.length > 5) {
    throw new ValidationError(
      "Too many positional arguments for method: dbstat. Expected at most 5 positional arguments plus an optional options object.",
    );
  }
  const scalarPositionals: (string | number | bigint | boolean)[] = [];
  for (const pos of positionals) {
    if (
      typeof pos !== "string" &&
      typeof pos !== "number" &&
      typeof pos !== "bigint" &&
      typeof pos !== "boolean"
    ) {
      return { ...mergedOpts, table: pos };
    }
    scalarPositionals.push(pos);
  }

  return applyDbstatResolvedPositionals(scalarPositionals, mergedOpts);
}
