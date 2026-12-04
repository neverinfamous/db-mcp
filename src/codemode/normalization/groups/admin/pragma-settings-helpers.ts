/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.pragmaSettings` (`admin.pragma`)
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
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";
import {
  assertBlankPositionalDoesNotConflict,
  coercePragmaValueCmp,
  hasPopulatedKey,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  PRAGMA_VALUE_KEYS,
} from "./pragma-record-helpers.js";

const PRAGMA_NAME_KEYS = new Set(["pragma", "name", "setting"]);

const PRAGMA_SETTINGS_STRING_CAMEL_KEYS = new Set([
  "pragma",
  "name",
  "setting",
  "schema",
  "database",
  "db",
  "alias",
]);

const WRITABLE_PRAGMAS = new Set([
  "journal_mode",
  "synchronous",
  "temp_store",
  "mmap_size",
  "page_size",
  "busy_timeout",
  "cache_size",
  "wal_autocheckpoint",
  "foreign_keys",
]);

/** True when targeting Code Mode `admin.pragmaSettings` or its `admin.pragma` alias (never another group). */
export function isAdminPragmaSettingsMethod(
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
    methodName === "pragmaSettings" ||
    methodName === "pragma" ||
    scopedKey === "admin.pragmaSettings" ||
    scopedKey === "admin.pragma"
  );
}

const cleanSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

const isKnownSchemaToken = (val: unknown): val is string =>
  typeof val === "string" &&
  ["main", "temp"].includes(cleanSchemaToken(val).toLowerCase());

const unwrapPragmaSettingsSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
): unknown => {
  if (items.length === 0) {
    return {};
  }
  if (items.some((x) => x === undefined || x === null)) {
    return { pragma: rawContainer };
  }
  if (items.length === 1) {
    const first: unknown = items[0];
    if (Array.isArray(first) || isSetObj(first)) {
      return { pragma: rawContainer };
    }
    return normalizeAdminPragmaSettingsSingleArg(first);
  }
  return normalizeAdminPragmaSettingsArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.pragmaSettings` / `admin.pragma` calls
 * while preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminPragmaSettingsSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { pragma: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { pragma: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { pragma: arg };
    }
    return unwrapPragmaSettingsSequence(arg, arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, true)
    ) {
      return { pragma: arg };
    }
    return unwrapPragmaSettingsSequence(Array.from(arg), arg);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasDirtyAdminValue(arg, new WeakSet(), true, true)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizePragmaObjectArg(
      plainMap,
      PRAGMA_SETTINGS_STRING_CAMEL_KEYS,
    );
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, PRAGMA_SETTINGS_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

function assertPragmaValueMatch(
  posValue: unknown,
  opts: Record<string, unknown>,
): void {
  if (posValue === undefined || posValue === null) {
    return;
  }
  const posCmp = coercePragmaValueCmp(posValue);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !PRAGMA_VALUE_KEYS.has(optKey) ||
      optVal === undefined ||
      optVal === null
    ) {
      continue;
    }
    const optCmp = coercePragmaValueCmp(optVal);
    if (!Object.is(posCmp, optCmp)) {
      throw new ValidationError(
        "Conflicting positional and options 'value' values: specify only one value or ensure they match",
      );
    }
  }
}

function classifyTwoSettingsPositionals(
  p0: unknown,
  p1: unknown,
  hasPragmaOpt: boolean,
  hasSchemaOpt: boolean,
  hasValueOpt: boolean,
): { posPragma?: unknown; posValue?: unknown; posSchema?: unknown } {
  const p0KnownSchema = isKnownSchemaToken(p0);
  const p1KnownSchema = isKnownSchemaToken(p1);
  const isScalarNonStr = (v: unknown): boolean =>
    typeof v === "number" || typeof v === "bigint" || typeof v === "boolean";
  if (
    hasPragmaOpt &&
    !hasValueOpt &&
    !hasSchemaOpt &&
    p1KnownSchema &&
    isScalarNonStr(p0)
  ) {
    return { posValue: p0, posSchema: p1 };
  }
  if (
    hasPragmaOpt &&
    !hasValueOpt &&
    !hasSchemaOpt &&
    p0KnownSchema &&
    isScalarNonStr(p1)
  ) {
    return { posSchema: p0, posValue: p1 };
  }
  if (p0KnownSchema && !p1KnownSchema) {
    return { posSchema: p0, posPragma: p1 };
  }
  if (!p0KnownSchema && p1KnownSchema) {
    return { posPragma: p0, posSchema: p1 };
  }
  if (
    typeof p0 === "string" &&
    typeof p1 === "string" &&
    !WRITABLE_PRAGMAS.has(cleanSchemaToken(p0).toLowerCase()) &&
    WRITABLE_PRAGMAS.has(cleanSchemaToken(p1).toLowerCase()) &&
    hasValueOpt &&
    !hasPragmaOpt &&
    !hasSchemaOpt
  ) {
    return { posSchema: p0, posPragma: p1 };
  }
  return { posPragma: p0, posValue: p1 };
}

function classifyThreeSettingsPositionals(
  p0: unknown,
  p1: unknown,
  p2: unknown,
): { posPragma?: unknown; posValue?: unknown; posSchema?: unknown } {
  const clean0 =
    typeof p0 === "string" ? cleanSchemaToken(p0).toLowerCase() : "";
  const clean1 =
    typeof p1 === "string" ? cleanSchemaToken(p1).toLowerCase() : "";
  const p2LooksLikeValue =
    typeof p2 === "number" ||
    typeof p2 === "boolean" ||
    typeof p2 === "bigint" ||
    (typeof p2 === "string" && /^-?\d+(?:\.\d+)?$/.test(p2.trim()));
  if (isKnownSchemaToken(p0)) {
    return { posSchema: p0, posPragma: p1, posValue: p2 };
  }
  if (isKnownSchemaToken(p1)) {
    return { posPragma: p0, posSchema: p1, posValue: p2 };
  }
  if (
    typeof p0 === "string" &&
    typeof p1 === "string" &&
    clean1 !== "" &&
    !WRITABLE_PRAGMAS.has(clean0) &&
    (WRITABLE_PRAGMAS.has(clean1) || p2LooksLikeValue)
  ) {
    return { posSchema: p0, posPragma: p1, posValue: p2 };
  }
  return { posPragma: p0, posValue: p1, posSchema: p2 };
}

function classifySettingsPositionals(
  positionals: readonly unknown[],
  hasPragmaOpt: boolean,
  hasSchemaOpt: boolean,
  hasValueOpt: boolean,
): { posPragma?: unknown; posValue?: unknown; posSchema?: unknown } {
  if (positionals.length === 1) {
    const p0 = positionals[0];
    if (
      typeof p0 === "number" ||
      typeof p0 === "bigint" ||
      typeof p0 === "boolean"
    ) {
      return { posValue: p0 };
    }
    if (isKnownSchemaToken(p0) && (hasPragmaOpt || hasSchemaOpt)) {
      return { posSchema: p0 };
    }
    return { posPragma: p0 };
  }
  if (positionals.length === 2) {
    return classifyTwoSettingsPositionals(
      positionals[0],
      positionals[1],
      hasPragmaOpt,
      hasSchemaOpt,
      hasValueOpt,
    );
  }
  if (positionals.length === 3) {
    return classifyThreeSettingsPositionals(
      positionals[0],
      positionals[1],
      positionals[2],
    );
  }
  return {};
}

const applyPragmaSettingsPositionals = (
  positionals: readonly unknown[],
  mergedOpts: Record<string, unknown>,
): Record<string, unknown> => {
  const hasPragmaOpt = hasPopulatedKey(mergedOpts, PRAGMA_NAME_KEYS, false);
  const hasSchemaOpt = hasPopulatedKey(mergedOpts, SCHEMA_KEYS, false);
  const hasValueOpt = hasPopulatedKey(mergedOpts, PRAGMA_VALUE_KEYS, true);
  const { posPragma, posValue, posSchema } = classifySettingsPositionals(
    positionals,
    hasPragmaOpt,
    hasSchemaOpt,
    hasValueOpt,
  );

  assertPositionalVsOptionsStrict(
    "pragma",
    posPragma,
    mergedOpts,
    PRAGMA_NAME_KEYS,
    valuesTrimEqual,
  );
  assertBlankPositionalDoesNotConflict(
    "pragma",
    posPragma,
    mergedOpts,
    PRAGMA_NAME_KEYS,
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
  assertPragmaValueMatch(posValue, mergedOpts);

  if (
    posPragma !== undefined &&
    !hasPopulatedKey(mergedOpts, PRAGMA_NAME_KEYS, true)
  ) {
    assignIfUnset(mergedOpts, "pragma", posPragma, false);
  }
  if (
    posSchema !== undefined &&
    !hasPopulatedKey(mergedOpts, SCHEMA_KEYS, true)
  ) {
    assignIfUnset(mergedOpts, "schema", posSchema, false);
  }
  if (posValue !== undefined && !hasValueOpt) {
    assignIfUnset(mergedOpts, "value", posValue, false);
  }
  return mergedOpts;
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.pragmaSettings(...)` / `pragma(...)` calls
 * while handling schema-first signatures cleanly and rejecting positional/options overrides,
 * `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminPragmaSettingsArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { pragma: raw };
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
    PRAGMA_SETTINGS_STRING_CAMEL_KEYS,
    false,
    [PRAGMA_NAME_KEYS, SCHEMA_KEYS, PRAGMA_VALUE_KEYS],
  );

  if (positionals.length > 3) {
    throw new ValidationError(
      "Too many positional arguments for method: pragmaSettings. Expected at most 3 positional arguments plus an optional options object.",
    );
  }
  for (const pos of positionals) {
    if (
      typeof pos !== "string" &&
      typeof pos !== "number" &&
      typeof pos !== "bigint" &&
      typeof pos !== "boolean"
    ) {
      return { ...mergedOpts, pragma: pos };
    }
  }

  return applyPragmaSettingsPositionals(positionals, mergedOpts);
}
