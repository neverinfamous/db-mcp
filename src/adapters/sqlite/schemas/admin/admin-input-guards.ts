/**
 * Cycle-Free Input Hygiene Guards for Backup & Analyze Admin Schemas
 *
 * Imports only `utils/type-guards.js` so both Code Mode and Direct MCP
 * preprocessors can reject non-plain prototypes, dirty containers, Symbol keys,
 * own `__proto__`/`constructor`/`prototype` properties, dirty primitives,
 * and cyclic structures without ESM circular-import risks.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";

/** Forbidden own property names that must be rejected regardless of enumerability. */
export const FORBIDDEN_ADMIN_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

/** True when a top-level value is a non-JSON primitive (`symbol`, `function`, `bigint`) disallowed as tool input. */
export function isDisallowedAdminPrimitive(val: unknown): boolean {
  return (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "bigint"
  );
}

/** True when an object has own Symbol keys or own `__proto__`/`constructor`/`prototype` (enumerable or non-enumerable). */
export function hasForbiddenAdminOwnKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.getOwnPropertyNames(val).some((key) =>
      FORBIDDEN_ADMIN_OWN_KEYS.has(key),
    )
  );
}

function hasDirtyAdminArray(
  val: unknown[],
  seen: WeakSet<object>,
  allowCleanContainers: boolean,
  allowBigInt: boolean,
): boolean {
  if (!allowCleanContainers || hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (let i = 0; i < val.length; i++) {
    if (
      !(i in val) ||
      hasDirtyAdminValue(val[i], seen, allowCleanContainers, allowBigInt)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
}

function hasDirtyAdminSet(
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
  allowCleanContainers: boolean,
  allowBigInt: boolean,
): boolean {
  if (!allowCleanContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const item of val) {
    if (hasDirtyAdminValue(item, seen, allowCleanContainers, allowBigInt)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
}

function hasDirtyAdminMap(
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
  allowCleanContainers: boolean,
  allowBigInt: boolean,
): boolean {
  if (!allowCleanContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length < 2) {
      seen.delete(val);
      return true;
    }
    const key: unknown = entry[0];
    const entryVal: unknown = entry[1];
    if (
      typeof key === "symbol" ||
      (typeof key === "object" && key !== null) ||
      FORBIDDEN_ADMIN_OWN_KEYS.has(String(key)) ||
      hasDirtyAdminValue(entryVal, seen, allowCleanContainers, allowBigInt)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
}

/** True when a value contains dirty primitives, non-plain objects, dirty containers, forbidden own keys, or cycles. */
export function hasDirtyAdminValue(
  val: unknown,
  seen = new WeakSet(),
  allowCleanContainers = false,
  allowBigInt = false,
): boolean {
  if (val === null || val === undefined) {
    return false;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    (!allowBigInt && typeof val === "bigint")
  ) {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenAdminOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return hasDirtyAdminArray(val, seen, allowCleanContainers, allowBigInt);
  }
  if (isSetLike(val)) {
    return hasDirtyAdminSet(val, seen, allowCleanContainers, allowBigInt);
  }
  if (isMapLike(val)) {
    return hasDirtyAdminMap(val, seen, allowCleanContainers, allowBigInt);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      hasDirtyAdminValue(val[k], seen, allowCleanContainers, allowBigInt)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return dirty;
}
