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
  assertPositionalVsOptionsStrict,
  isDirtyAdminArgStrict,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  assignIfUnset,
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
  coerceOptimizeMaskCmp,
  coercePragmaValueCmp,
  hasPopulatedKey,
  isDirtyOrNonPlainArg,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  PRAGMA_VALUE_KEYS,
  pragmaOptionValuesMatch,
  pruneRecordBlankStringGroups,
} from "./pragma-record-helpers.js";

export {
  assertAliasGroupsConsistent,
  assertBlankPositionalDoesNotConflict,
  coercePragmaValueCmp,
  hasPopulatedKey,
  isDirtyOrNonPlainArg,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  PRAGMA_VALUE_KEYS,
  pragmaOptionValuesMatch,
  pruneRecordBlankStringGroups,
};

const PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS = new Set([
  "schema",
  "database",
  "db",
  "alias",
]);

/** True when targeting Code Mode `admin.pragmaOptimize` (never another group). */
export function isAdminPragmaOptimizeMethod(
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
  return (
    methodName === "pragmaOptimize" || scopedKey === "admin.pragmaOptimize"
  );
}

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

const unwrapPragmaOptimizeSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  methodName: string,
  scopedKey: string | undefined,
): unknown => {
  if (items.length === 0) {
    return {};
  }
  if (items.some((x) => x === undefined || x === null)) {
    return { mask: rawContainer };
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    if (Array.isArray(first) || isSetObj(first)) {
      return { mask: rawContainer };
    }
    return normalizeAdminPragmaOptimizeSingleArg(first, methodName, scopedKey);
  }
  return normalizeAdminPragmaOptimizeArgs(items);
};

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
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { mask: arg };
    }
    return unwrapPragmaOptimizeSequence(arg, arg, methodName, scopedKey);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { mask: arg };
    }
    return unwrapPragmaOptimizeSequence(
      Array.from(arg),
      arg,
      methodName,
      scopedKey,
    );
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasDirtyAdminValue(arg, new WeakSet(), true, true)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizePragmaObjectArg(
      plainMap,
      PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS,
    );
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

function classifyPragmaOptimizePositionals(
  positionals: readonly unknown[],
):
  | { kind: "nonScalar"; nonScalar: unknown }
  | { kind: "scalars"; posMask: unknown; posSchema: unknown } {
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
      return { kind: "nonScalar", nonScalar: pos };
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
  return {
    kind: "scalars",
    posMask: maskPositionals[0],
    posSchema: schemaPositionals[0],
  };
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
    if (isDirtyAdminArgStrict(raw)) {
      return { mask: raw };
    }
  }
  const definedArgs = rawArgs
    .map(unwrapCleanSlotStrict)
    .filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    PRAGMA_OPTIMIZE_STRING_CAMEL_KEYS,
    true,
    [SCHEMA_KEYS],
  );

  const classified = classifyPragmaOptimizePositionals(positionals);
  if (classified.kind === "nonScalar") {
    return { ...mergedOpts, mask: classified.nonScalar };
  }
  const { posMask, posSchema } = classified;

  if (posMask !== undefined) {
    const optMask = mergedOpts["mask"];
    if (
      optMask !== undefined &&
      optMask !== null &&
      !Object.is(coerceOptimizeMaskCmp(posMask), coerceOptimizeMaskCmp(optMask))
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'mask' values: specify only one mask or ensure they match",
      );
    }
  }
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

  assignIfUnset(mergedOpts, "mask", posMask, false);
  if (
    posSchema !== undefined &&
    !hasPopulatedKey(mergedOpts, SCHEMA_KEYS, true)
  ) {
    assignIfUnset(mergedOpts, "schema", posSchema, false);
  }
  return mergedOpts;
}
