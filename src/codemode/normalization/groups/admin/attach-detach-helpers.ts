/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.attachDatabase` (`admin.attach`) and `admin.detachDatabase` (`admin.detach`)
 */

import { hasDirtyAdminValue, hasForbiddenAdminOwnKeys } from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import {
  ATTACH_ALL_PATH_KEYS,
  ATTACH_SCHEMA_KEYS_SET,
  mergeAttachOptionRecords,
  normalizeAttachObjectRecord,
  resolveAttachPositionalsAndOptions,
  resolveDetachPositionalsAndOptions,
} from "../../../../adapters/sqlite/schemas/admin/attach-detach-container.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";
import {
  isDirtyOrNonPlainArg,
  partitionRecordsAndPositionals,
} from "./pragma-optimize-helpers.js";

/** True when targeting Code Mode `admin.attachDatabase` or `admin.attach` (never sibling groups). */
export function isAdminAttachMethod(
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
    methodName === "attachDatabase" ||
    methodName === "attach" ||
    scopedKey === "admin.attachDatabase" ||
    scopedKey === "admin.attach"
  );
}

/** True when targeting Code Mode `admin.detachDatabase` or `admin.detach` (never sibling groups). */
export function isAdminDetachMethod(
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
    methodName === "detachDatabase" ||
    methodName === "detach" ||
    scopedKey === "admin.detachDatabase" ||
    scopedKey === "admin.detach"
  );
}

const hasAnyPopulatedAliasKey = (rec: Record<string, unknown>): boolean => {
  for (const [k, v] of Object.entries(rec)) {
    if (!ATTACH_SCHEMA_KEYS_SET.has(k) || v === undefined || v === null) {
      continue;
    }
    if (typeof v !== "string" || v.trim() !== "") {
      return true;
    }
  }
  return false;
};

const stripSharedPathKeysOnDetach = (
  rec: Record<string, unknown>,
): Record<string, unknown> => {
  if (!hasAnyPopulatedAliasKey(rec)) {
    return rec;
  }
  const out: Record<string, unknown> = { ...rec };
  for (const k of ATTACH_ALL_PATH_KEYS) {
    Reflect.deleteProperty(out, k);
  }
  return out;
};

const unwrapNonNullishAttachArg = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) {
    return arg;
  }
  if (isSetObj(arg)) {
    const items = Array.from(arg);
    if (items.length !== 1) return arg;
    const inner: unknown = items[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner)
      ? isDirtyMap(inner)
        ? arg
        : mapToSafePlainObject(inner)
      : inner;
  }
  if (Array.isArray(arg)) {
    if (arg.length !== 1) return arg;
    const inner: unknown = arg[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner)
      ? isDirtyMap(inner)
        ? arg
        : mapToSafePlainObject(inner)
      : inner;
  }
  if (isMapObj(arg)) {
    return mapToSafePlainObject(arg);
  }
  return arg;
};

const isDisallowedMultiSlot = (val: unknown): boolean =>
  typeof val === "symbol" ||
  typeof val === "function" ||
  typeof val === "bigint" ||
  isDirtyOrNonPlainArg(val);

const prepareMultiAttachDetachArgs = (
  rawArgs: readonly unknown[],
  wrapKey: "filepath" | "alias",
):
  | { earlyReturn: Record<string, unknown> }
  | { records: Record<string, unknown>[]; positionals: unknown[] } => {
  for (const raw of rawArgs) {
    if (isDisallowedMultiSlot(raw) || hasDirtyAdminValue(raw, new WeakSet(), true, false)) {
      return { earlyReturn: { [wrapKey]: raw } };
    }
  }
  const unwrapped = rawArgs.map(unwrapNonNullishAttachArg);
  for (const item of unwrapped) {
    if (isDisallowedMultiSlot(item) || hasDirtyAdminValue(item, new WeakSet(), true, false)) {
      return { earlyReturn: { [wrapKey]: item } };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return { earlyReturn: {} };
  }
  return partitionRecordsAndPositionals(definedArgs);
};

const normalizeMultiAttachDetachArgs = (
  rawArgs: readonly unknown[],
  isAttach: boolean,
): Record<string, unknown> => {
  const prep = prepareMultiAttachDetachArgs(
    rawArgs,
    isAttach ? "filepath" : "alias",
  );
  if ("earlyReturn" in prep) {
    return prep.earlyReturn;
  }
  const merged = mergeAttachOptionRecords(prep.records, true, isAttach);
  if (!merged.ok) {
    throw new ValidationError(merged.error);
  }
  const resolved = isAttach
    ? resolveAttachPositionalsAndOptions(prep.positionals, merged.record)
    : resolveDetachPositionalsAndOptions(prep.positionals, merged.record);
  if (!resolved.ok) {
    throw new ValidationError(resolved.error);
  }
  return isAttach
    ? resolved.record
    : stripSharedPathKeysOnDetach(resolved.record);
};

const normalizeSingleAttachSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  isAttach: boolean,
): unknown => {
  const wrapKey = isAttach ? "filepath" : "alias";
  if (
    items.some(
      (x) =>
        x === null ||
        x === undefined ||
        Array.isArray(x) ||
        isSetObj(x),
    )
  ) {
    return { [wrapKey]: rawContainer };
  }
  if (items.length === 0) {
    return {};
  }
  if (items.length === 1) {
    return normalizeSingleAttachInput(items[0], isAttach);
  }
  return normalizeMultiAttachDetachArgs(items, isAttach);
};

const normalizeSingleAttachInput = (
  arg: unknown,
  isAttach: boolean,
): unknown => {
  const wrapKey = isAttach ? "filepath" : "alias";
  if (arg === undefined) return undefined;
  if (arg === null) return { [wrapKey]: null };
  if (
    typeof arg === "symbol" ||
    typeof arg === "function" ||
    typeof arg === "bigint"
  ) {
    return arg;
  }
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "boolean"
  ) {
    return { [wrapKey]: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { [wrapKey]: arg };
    }
    return normalizeSingleAttachSequence(arg, arg, isAttach);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { [wrapKey]: arg };
    }
    return normalizeSingleAttachSequence(Array.from(arg), arg, isAttach);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    if (hasDirtyAdminValue(plainMap, new WeakSet(), true, false)) {
      return arg;
    }
    const normalizedMap = normalizeAttachObjectRecord(plainMap);
    return isAttach ? normalizedMap : stripSharedPathKeysOnDetach(normalizedMap);
  }
  if (typeof arg === "object") {
    if (!isPlainArgRecord(arg) || hasDirtyAdminValue(arg, new WeakSet(), true, false)) {
      return arg;
    }
    const normalizedObj = normalizeAttachObjectRecord(arg);
    return isAttach ? normalizedObj : stripSharedPathKeysOnDetach(normalizedObj);
  }
  return arg;
};

/**
 * Normalize single-argument Code Mode `admin.attachDatabase` / `admin.attach` calls
 * while preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminAttachSingleArg(arg: unknown): unknown {
  return normalizeSingleAttachInput(arg, true);
}

/**
 * Normalize single-argument Code Mode `admin.detachDatabase` / `admin.detach` calls
 * while preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminDetachSingleArg(arg: unknown): unknown {
  return normalizeSingleAttachInput(arg, false);
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.attachDatabase(...)` / `attach(...)` calls
 * while rejecting conflicting positional/options overrides, `snake_case` collisions, excess
 * positionals, dirty containers, and non-plain objects.
 */
export function normalizeAdminAttachArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiAttachDetachArgs(rawArgs, true);
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.detachDatabase(...)` / `detach(...)` calls
 * while rejecting conflicting positional/options overrides, `snake_case` collisions, excess
 * positionals, dirty containers, and non-plain objects.
 */
export function normalizeAdminDetachArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiAttachDetachArgs(rawArgs, false);
}
