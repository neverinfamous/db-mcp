/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.vacuumInto` (`admin.compact`) and `admin.dump` (`admin.sqlDump`,
 * `admin.exportSql`, `admin.exportDump`).
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import {
  DUMP_PATH_KEYS_SET,
  VACUUM_INTO_PATH_KEYS_SET,
  hasAnyPopulatedVacuumDumpKey,
  mergeVacuumDumpOptionRecords,
  normalizeVacuumIntoDumpObjectRecord,
} from "../../../../adapters/sqlite/schemas/admin/vacuum-into-dump-container.js";
import { resolveVacuumDumpPositionalsAndOptions } from "../../../../adapters/sqlite/schemas/admin/vacuum-into-dump-positional.js";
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

/** True when targeting Code Mode `admin.vacuumInto` or `admin.compact` (never sibling groups). */
export function isAdminVacuumIntoMethod(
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
    methodName === "vacuumInto" ||
    methodName === "compact" ||
    scopedKey === "admin.vacuumInto" ||
    scopedKey === "admin.compact"
  );
}

/** True when targeting Code Mode `admin.dump`, `sqlDump`, `exportSql`, or `exportDump` (never sibling groups). */
export function isAdminDumpMethod(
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
    methodName === "dump" ||
    methodName === "sqlDump" ||
    methodName === "exportSql" ||
    methodName === "exportDump" ||
    scopedKey === "admin.dump" ||
    scopedKey === "admin.sqlDump" ||
    scopedKey === "admin.exportSql" ||
    scopedKey === "admin.exportDump"
  );
}

const isDisallowedMultiSlot = (val: unknown): boolean =>
  typeof val === "symbol" ||
  typeof val === "function" ||
  typeof val === "bigint" ||
  isDirtyOrNonPlainArg(val);

const unwrapNonNullishSingleSlot = (arg: unknown): unknown => {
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

const prepareMultiVacuumDumpArgs = (
  rawArgs: readonly unknown[],
):
  | { earlyReturn: Record<string, unknown> }
  | { records: Record<string, unknown>[]; positionals: unknown[] } => {
  for (const raw of rawArgs) {
    if (
      isDisallowedMultiSlot(raw) ||
      hasDirtyAdminValue(raw, new WeakSet(), true, false)
    ) {
      return { earlyReturn: { outputPath: raw } };
    }
  }

  const unwrapped = rawArgs.map(unwrapNonNullishSingleSlot);
  for (const item of unwrapped) {
    if (
      isDisallowedMultiSlot(item) ||
      Array.isArray(item) ||
      isSetObj(item) ||
      hasDirtyAdminValue(item, new WeakSet(), true, false)
    ) {
      return { earlyReturn: { outputPath: item } };
    }
  }

  const trimmed = [...unwrapped];
  while (
    trimmed.length > 0 &&
    (trimmed[trimmed.length - 1] === undefined ||
      trimmed[trimmed.length - 1] === null)
  ) {
    trimmed.pop();
  }
  if (trimmed.length === 0) {
    return { earlyReturn: {} };
  }

  return partitionRecordsAndPositionals(trimmed);
};

const normalizeMultiVacuumDumpArgs = (
  rawArgs: readonly unknown[],
  isDump: boolean,
): Record<string, unknown> => {
  const prep = prepareMultiVacuumDumpArgs(rawArgs);
  if ("earlyReturn" in prep) {
    return prep.earlyReturn;
  }

  const merged = mergeVacuumDumpOptionRecords(prep.records, isDump, true);
  if (!merged.ok) {
    throw new ValidationError(merged.error);
  }

  const pathKeysSet = isDump ? DUMP_PATH_KEYS_SET : VACUUM_INTO_PATH_KEYS_SET;
  const hasOptsPath = hasAnyPopulatedVacuumDumpKey(merged.record, pathKeysSet);
  const effectivePositionals =
    prep.records.length > 0 && hasOptsPath
      ? prep.positionals.filter((p) => p !== undefined && p !== null)
      : prep.positionals;

  const resolved = resolveVacuumDumpPositionalsAndOptions(
    effectivePositionals,
    merged.record,
    isDump,
  );
  if (!resolved.ok) {
    throw new ValidationError(resolved.error);
  }
  return resolved.record;
};

const normalizeSingleVacuumDumpSequence = (
  items: readonly unknown[],
  rawContainer: unknown,
  isDump: boolean,
): unknown => {
  if (
    items.some(
      (x) =>
        x === null ||
        x === undefined ||
        Array.isArray(x) ||
        isSetObj(x),
    )
  ) {
    return { outputPath: rawContainer };
  }
  if (items.length === 0) {
    return {};
  }
  if (items.length === 1) {
    return normalizeSingleVacuumDumpInput(items[0], isDump);
  }
  return normalizeMultiVacuumDumpArgs(items, isDump);
};

const normalizeSingleVacuumDumpInput = (
  arg: unknown,
  isDump: boolean,
): unknown => {
  if (arg === undefined) {
    return undefined;
  }
  if (arg === null) {
    return { outputPath: null };
  }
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
    return { outputPath: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { outputPath: arg };
    }
    return normalizeSingleVacuumDumpSequence(arg, arg, isDump);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { outputPath: arg };
    }
    return normalizeSingleVacuumDumpSequence(Array.from(arg), arg, isDump);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    if (hasDirtyAdminValue(plainMap, new WeakSet(), true, false)) {
      return arg;
    }
    return normalizeVacuumIntoDumpObjectRecord(plainMap, isDump);
  }
  if (typeof arg === "object") {
    if (
      !isPlainArgRecord(arg) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return arg;
    }
    return normalizeVacuumIntoDumpObjectRecord(arg, isDump);
  }
  return arg;
};

/**
 * Normalize single-argument Code Mode `admin.vacuumInto` / `admin.compact` calls
 * while preserving dirty/sparse containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminVacuumIntoSingleArg(arg: unknown): unknown {
  return normalizeSingleVacuumDumpInput(arg, false);
}

/**
 * Normalize single-argument Code Mode `admin.dump` / `sqlDump` / `exportSql` /
 * `exportDump` calls while preserving dirty/sparse containers, non-plain prototypes,
 * Symbols, forbidden own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminDumpSingleArg(arg: unknown): unknown {
  return normalizeSingleVacuumDumpInput(arg, true);
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.vacuumInto(...)` / `compact(...)` calls
 * while rejecting conflicting positional/options overrides, `snake_case` collisions, excess
 * positionals, dirty containers, and non-plain objects.
 */
export function normalizeAdminVacuumIntoArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiVacuumDumpArgs(rawArgs, false);
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.dump(...)` / `sqlDump(...)` /
 * `exportSql(...)` / `exportDump(...)` calls while rejecting conflicting positional/options
 * overrides, `snake_case` collisions, excess positionals, dirty containers, and non-plain objects.
 */
export function normalizeAdminDumpArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeMultiVacuumDumpArgs(rawArgs, true);
}
