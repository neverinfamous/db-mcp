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
  assertStringGroupMatch,
  assignIfUnset,
  identifiersEqual,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  SCHEMA_KEYS,
  unwrapCleanArg,
  valuesTrimEqual,
} from "./integrity-optimize-shared.js";
import {
  coercePragmaValueCmp,
  hasPopulatedKey,
  isDirtyOrNonPlainArg,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  PRAGMA_VALUE_KEYS,
} from "./pragma-optimize-helpers.js";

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

/** True when targeting Code Mode `admin.pragmaSettings` or its `admin.pragma` alias. */
export function isAdminPragmaSettingsMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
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
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { pragma: arg };
    }
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      return arg[0] === undefined
        ? {}
        : normalizeAdminPragmaSettingsSingleArg(arg[0]);
    }
    return normalizeAdminPragmaSettingsArgs(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { pragma: arg };
    }
    const items = Array.from(arg);
    if (items.length === 0) return {};
    if (items.length === 1) {
      return items[0] === undefined
        ? {}
        : normalizeAdminPragmaSettingsSingleArg(items[0]);
    }
    return normalizeAdminPragmaSettingsArgs(items);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizePragmaObjectArg(plainMap, PRAGMA_SETTINGS_STRING_CAMEL_KEYS);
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

/**
 * Normalize multi-argument Code Mode `sqlite.admin.pragmaSettings(...)` / `pragma(...)` calls
 * while handling schema-first signatures cleanly and rejecting positional/options overrides,
 * `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminPragmaSettingsArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainArg(raw)) {
      return { pragma: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainArg(item)) {
      return { pragma: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    PRAGMA_SETTINGS_STRING_CAMEL_KEYS,
    false,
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

  const hasPragmaOpt = hasPopulatedKey(mergedOpts, PRAGMA_NAME_KEYS, false);
  const hasSchemaOpt = hasPopulatedKey(mergedOpts, SCHEMA_KEYS, false);
  const hasValueOpt = hasPopulatedKey(mergedOpts, PRAGMA_VALUE_KEYS, true);

  let posPragma: unknown;
  let posValue: unknown;
  let posSchema: unknown;

  if (positionals.length === 1) {
    const p0 = positionals[0];
    if (
      typeof p0 === "number" ||
      typeof p0 === "bigint" ||
      typeof p0 === "boolean"
    ) {
      posValue = p0;
    } else if (isKnownSchemaToken(p0) && (hasPragmaOpt || hasSchemaOpt)) {
      posSchema = p0;
    } else {
      posPragma = p0;
    }
  } else if (positionals.length === 2) {
    const [p0, p1] = positionals;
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
      posValue = p0;
      posSchema = p1;
    } else if (
      hasPragmaOpt &&
      !hasValueOpt &&
      !hasSchemaOpt &&
      p0KnownSchema &&
      isScalarNonStr(p1)
    ) {
      posSchema = p0;
      posValue = p1;
    } else if (p0KnownSchema && !p1KnownSchema) {
      posSchema = p0;
      posPragma = p1;
    } else if (!p0KnownSchema && p1KnownSchema) {
      posPragma = p0;
      posSchema = p1;
    } else if (
      typeof p0 === "string" &&
      typeof p1 === "string" &&
      !WRITABLE_PRAGMAS.has(cleanSchemaToken(p0).toLowerCase()) &&
      WRITABLE_PRAGMAS.has(cleanSchemaToken(p1).toLowerCase()) &&
      hasValueOpt &&
      !hasPragmaOpt &&
      !hasSchemaOpt
    ) {
      posSchema = p0;
      posPragma = p1;
    } else {
      posPragma = p0;
      posValue = p1;
    }
  } else if (positionals.length === 3) {
    const [p0, p1, p2] = positionals;
    const p0KnownSchema = isKnownSchemaToken(p0);
    const p1KnownSchema = isKnownSchemaToken(p1);
    const clean0 =
      typeof p0 === "string" ? cleanSchemaToken(p0).toLowerCase() : "";
    const clean1 =
      typeof p1 === "string" ? cleanSchemaToken(p1).toLowerCase() : "";
    const p2LooksLikeValue =
      typeof p2 === "number" ||
      typeof p2 === "boolean" ||
      typeof p2 === "bigint" ||
      (typeof p2 === "string" && /^-?\d+(?:\.\d+)?$/.test(p2.trim()));
    if (p0KnownSchema) {
      posSchema = p0;
      posPragma = p1;
      posValue = p2;
    } else if (p1KnownSchema) {
      posPragma = p0;
      posSchema = p1;
      posValue = p2;
    } else if (
      typeof p0 === "string" &&
      typeof p1 === "string" &&
      clean1 !== "" &&
      !WRITABLE_PRAGMAS.has(clean0) &&
      (WRITABLE_PRAGMAS.has(clean1) || p2LooksLikeValue)
    ) {
      posSchema = p0;
      posPragma = p1;
      posValue = p2;
    } else {
      posPragma = p0;
      posValue = p1;
      posSchema = p2;
    }
  }

  assertStringGroupMatch(
    "pragma",
    posPragma,
    mergedOpts,
    PRAGMA_NAME_KEYS,
    valuesTrimEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );
  assertPragmaValueMatch(posValue, mergedOpts);

  if (posPragma !== undefined && !hasPragmaOpt) {
    assignIfUnset(mergedOpts, "pragma", posPragma, true);
  }
  if (posSchema !== undefined && !hasSchemaOpt) {
    assignIfUnset(mergedOpts, "schema", posSchema, true);
  }
  if (posValue !== undefined && !hasValueOpt) {
    assignIfUnset(mergedOpts, "value", posValue, false);
  }
  return mergedOpts;
}
