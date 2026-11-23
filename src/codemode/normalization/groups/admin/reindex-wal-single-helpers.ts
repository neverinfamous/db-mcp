/**
 * Code Mode Single-Arg, Container & Prototype Hygiene Helpers
 * for `admin.reindex` and `admin.wal`.
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import {
  normalizeReindexWalObjectRecord,
  REINDEX_ALL_KEYS_SET,
  WAL_ALL_KEYS_SET,
} from "../../../../adapters/sqlite/schemas/admin/reindex-wal-container.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  isDirtyMap,
  isMapObj,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";

/** True when targeting Code Mode `admin.reindex` (never another group). */
export function isAdminReindexMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.reindex") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "reindex";
}

/** True when targeting Code Mode `admin.wal` (never `monitoring.wal`). */
export function isAdminWalMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") {
    return false;
  }
  if (scopedKey === "admin.wal") {
    return true;
  }
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) {
    return false;
  }
  return methodName === "wal";
}

/**
 * True when an argument is a disallowed primitive (`symbol`/`function`/`bigint`),
 * dirty/sparse container, non-plain object, forbidden own key holder, or cyclic.
 */
export function isDirtyOrNonPlainReindexWalArg(val: unknown): boolean {
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "bigint"
  ) {
    return true;
  }
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      isSparseArray(val) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  if (isSetObj(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  if (isMapObj(val)) {
    return (
      isDirtyMap(val) || hasDirtyAdminValue(val, new WeakSet(), true, false)
    );
  }
  return (
    !isPlainZeroArgObject(val) ||
    hasForbiddenAdminOwnKeys(val) ||
    hasDirtyAdminValue(val, new WeakSet(), true, false)
  );
}

/**
 * Normalize single-argument Code Mode `admin.reindex` calls while preserving
 * dirty/sparse/nullish containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminReindexSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { target: null };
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
    return { target: arg };
  }
  if (Array.isArray(arg)) {
    if (isDirtyOrNonPlainReindexWalArg(arg) || arg.length >= 2) {
      return arg;
    }
    if (arg.length === 0) return {};
    const first: unknown = arg[0];
    if (
      first === undefined ||
      first === null ||
      Array.isArray(first) ||
      isSetObj(first)
    ) {
      return { target: arg };
    }
    return normalizeAdminReindexSingleArg(first);
  }
  if (isSetObj(arg)) {
    if (isDirtyOrNonPlainReindexWalArg(arg)) {
      return arg;
    }
    const items = Array.from(arg);
    if (items.length === 0) return {};
    if (items.length >= 2) return arg;
    const first: unknown = items[0];
    if (
      first === undefined ||
      first === null ||
      Array.isArray(first) ||
      isSetObj(first)
    ) {
      return { target: arg };
    }
    return normalizeAdminReindexSingleArg(first);
  }
  if (isMapObj(arg)) {
    if (isDirtyOrNonPlainReindexWalArg(arg)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizeReindexWalObjectRecord(plainMap, REINDEX_ALL_KEYS_SET);
  }
  if (typeof arg === "object") {
    return isDirtyOrNonPlainReindexWalArg(arg)
      ? arg
      : normalizeReindexWalObjectRecord(
          arg as Record<string, unknown>,
          REINDEX_ALL_KEYS_SET,
        );
  }
  return arg;
}

/**
 * Normalize single-argument Code Mode `admin.wal` calls while preserving
 * dirty/sparse/nullish containers, non-plain prototypes, Symbols, forbidden
 * own keys, and `snake_case` collisions for clean validation rejection.
 */
export function normalizeAdminWalSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { action: null };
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
    return { action: arg };
  }
  if (Array.isArray(arg)) {
    if (
      isDirtyOrNonPlainReindexWalArg(arg) ||
      arg.length === 0 ||
      arg.length >= 2
    ) {
      return arg;
    }
    const first: unknown = arg[0];
    if (
      first === undefined ||
      first === null ||
      Array.isArray(first) ||
      isSetObj(first)
    ) {
      return { action: arg };
    }
    return normalizeAdminWalSingleArg(first);
  }
  if (isSetObj(arg)) {
    if (isDirtyOrNonPlainReindexWalArg(arg)) {
      return arg;
    }
    const items = Array.from(arg);
    if (items.length === 0 || items.length >= 2) return arg;
    const first: unknown = items[0];
    if (
      first === undefined ||
      first === null ||
      Array.isArray(first) ||
      isSetObj(first)
    ) {
      return { action: arg };
    }
    return normalizeAdminWalSingleArg(first);
  }
  if (isMapObj(arg)) {
    if (isDirtyOrNonPlainReindexWalArg(arg)) {
      return arg;
    }
    const plainMap = mapToSafePlainObject(arg);
    return normalizeReindexWalObjectRecord(plainMap, WAL_ALL_KEYS_SET);
  }
  if (typeof arg === "object") {
    return isDirtyOrNonPlainReindexWalArg(arg)
      ? arg
      : normalizeReindexWalObjectRecord(
          arg as Record<string, unknown>,
          WAL_ALL_KEYS_SET,
        );
  }
  return arg;
}
