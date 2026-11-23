/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.pragmaOptimize` and shared PRAGMA normalization utilities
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
  SCHEMA_KEYS,
  unwrapCleanArg,
} from "./integrity-optimize-shared.js";

export const PRAGMA_VALUE_KEYS = new Set([
  "value",
  "newValue",
  "new_value",
  "val",
]);

const PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS = new Set([
  "schema",
  "database",
  "db",
  "alias",
]);

/** True when targeting Code Mode `admin.pragmaOptimize`. */
export function isAdminPragmaOptimizeMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "pragmaOptimize" || scopedKey === "admin.pragmaOptimize"
  );
}

/** True when an argument is a dirty/sparse container or non-plain object. */
export const isDirtyOrNonPlainArg = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isSetObj(val) || isMapObj(val)) {
    return isDirtyContainerOrSparse(val);
  }
  return !isPlainArgRecord(val);
};

const isOptimizeNumericPositional = (val: unknown): boolean =>
  typeof val === "number" ||
  typeof val === "bigint" ||
  (typeof val === "string" &&
    val.trim() !== "" &&
    !/^0[xbo]/i.test(val.trim()) &&
    /^-?\d+(?:\.\d+)?$/.test(val.trim()));

const isSingleStringMaskLiteral = (val: unknown): boolean =>
  typeof val === "string" &&
  (val.trim() === "" ||
    /^0[xbo]/i.test(val.trim()) ||
    /^-?\d+(?:\.\d+)?$/.test(val.trim()));

const coerceOptimizeMaskCmp = (rawVal: unknown): unknown => {
  if (typeof rawVal === "bigint") {
    const num = Number(rawVal);
    return Number.isSafeInteger(num) ? num : rawVal;
  }
  if (typeof rawVal === "number") {
    return Object.is(rawVal, -0) ? 0 : rawVal;
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return rawVal;
};

/** Normalize scalar BigInt/-0 for PRAGMA value equality comparison. */
export const coercePragmaValueCmp = (rawVal: unknown): unknown => {
  if (typeof rawVal === "bigint") {
    const num = Number(rawVal);
    return Number.isSafeInteger(num) ? num : rawVal;
  }
  if (typeof rawVal === "number") {
    return Object.is(rawVal, -0) ? 0 : rawVal;
  }
  return rawVal;
};

/**
 * Normalize an options object for PRAGMA tools in key-order-independent fashion,
 * preserving conflicting `snake_case` values (including quoted-empty strings and
 * blank value overrides) while folding nullish/unquoted-blank string fallbacks.
 */
export function normalizePragmaObjectArg(
  arg: Record<string, unknown>,
  stringCamelKeys: ReadonlySet<string>,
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
    const isStrField = stringCamelKeys.has(camelKey);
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

/** Merge multiple plain PRAGMA options records, rejecting conflicting non-nullish keys. */
export function mergePragmaOptionRecords(
  records: readonly Record<string, unknown>[],
  stringCamelKeys: ReadonlySet<string>,
  isOptimize: boolean,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, stringCamelKeys);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (!(k in merged) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) {
        continue;
      }
      const isStrField = stringCamelKeys.has(k);
      if (isStrField) {
        if (!isBlankLiteral(v) && !Object.is(merged[k], v)) {
          if (isBlankLiteral(merged[k])) {
            defineProp(merged, k, v);
          } else {
            throw new ValidationError(
              `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
            );
          }
        }
        continue;
      }
      const prevCmp = isOptimize
        ? coerceOptimizeMaskCmp(merged[k])
        : PRAGMA_VALUE_KEYS.has(k)
          ? coercePragmaValueCmp(merged[k])
          : merged[k];
      const nextCmp = isOptimize
        ? coerceOptimizeMaskCmp(v)
        : PRAGMA_VALUE_KEYS.has(k)
          ? coercePragmaValueCmp(v)
          : v;
      if (!Object.is(prevCmp, nextCmp)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }
  return merged;
}

/** Partition unwrapped Code Mode arguments into plain options records and positional values. */
export function partitionRecordsAndPositionals(items: readonly unknown[]): {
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

/** Return true when at least one key in `keys` is populated on `opts`. */
export function hasPopulatedKey(
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
  allowBlankString: boolean,
): boolean {
  for (const k of keys) {
    const v = opts[k];
    if (v === undefined || v === null) {
      continue;
    }
    if (!allowBlankString && isBlankLiteral(v)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Normalize single-argument Code Mode `admin.pragmaOptimize` calls while preserving
 * dirty/sparse containers, non-plain prototypes, Symbols, forbidden own keys, and
 * `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminPragmaOptimizeSingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { mask: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { mask: arg };
  }
  if (typeof arg === "string") {
    return isSingleStringMaskLiteral(arg) ? { mask: arg } : { schema: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { mask: arg };
    }
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      return arg[0] === undefined
        ? {}
        : normalizeAdminPragmaOptimizeSingleArg(arg[0], methodName, scopedKey);
    }
    return normalizeAdminPragmaOptimizeArgs(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { mask: arg };
    }
    const items = Array.from(arg);
    if (items.length === 0) return {};
    if (items.length === 1) {
      return items[0] === undefined
        ? {}
        : normalizeAdminPragmaOptimizeSingleArg(
            items[0],
            methodName,
            scopedKey,
          );
    }
    return normalizeAdminPragmaOptimizeArgs(items);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizePragmaObjectArg(plainMap, PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.pragmaOptimize(...)` calls while
 * rejecting conflicting positional/options overrides, excess positionals, dirty
 * containers, and non-plain objects.
 */
export function normalizeAdminPragmaOptimizeArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainArg(raw)) {
      return { mask: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainArg(item)) {
      return { mask: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS,
    true,
  );

  if (positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: pragmaOptimize. Expected at most 2 positional arguments plus an optional options object.",
    );
  }

  const maskPositionals: unknown[] = [];
  const schemaPositionals: unknown[] = [];
  for (const pos of positionals) {
    if (
      typeof pos !== "string" &&
      typeof pos !== "number" &&
      typeof pos !== "bigint" &&
      typeof pos !== "boolean"
    ) {
      return { ...mergedOpts, mask: pos };
    }
    if (isOptimizeNumericPositional(pos)) {
      maskPositionals.push(pos);
    } else if (typeof pos === "string" && !isSingleStringMaskLiteral(pos)) {
      schemaPositionals.push(pos);
    } else {
      maskPositionals.push(pos);
    }
  }

  if (maskPositionals.length > 1) {
    throw new ValidationError(
      "Too many numeric positional arguments for method: pragmaOptimize. Expected at most 'mask'.",
    );
  }
  if (schemaPositionals.length > 1) {
    throw new ValidationError(
      "Too many string positional arguments for method: pragmaOptimize. Expected at most 'schema'.",
    );
  }

  const posMask = maskPositionals[0];
  const posSchema = schemaPositionals[0];

  if (posMask !== undefined) {
    const optMask = mergedOpts["mask"];
    if (optMask !== undefined && optMask !== null) {
      if (
        !Object.is(
          coerceOptimizeMaskCmp(posMask),
          coerceOptimizeMaskCmp(optMask),
        )
      ) {
        throw new ValidationError(
          "Conflicting positional and options 'mask' values: specify only one mask or ensure they match",
        );
      }
    }
  }
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );

  assignIfUnset(mergedOpts, "mask", posMask, false);
  if (
    posSchema !== undefined &&
    !hasPopulatedKey(mergedOpts, SCHEMA_KEYS, false)
  ) {
    assignIfUnset(mergedOpts, "schema", posSchema, true);
  }
  return mergedOpts;
}
