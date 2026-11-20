import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { hasForbiddenContainerKey } from "./query-analysis-preprocess.js";

export function isSetObject(val: unknown): val is object & Iterable<unknown> {
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

export function isMapObject(val: unknown): val is Map<unknown, unknown> {
  return (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  );
}

function isDateObject(val: unknown): boolean {
  return (
    val instanceof Date ||
    Object.prototype.toString.call(val) === "[object Date]"
  );
}

function isCleanSingleWrapper(val: unknown): { clean: boolean; inner: unknown } {
  if (isSetObject(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return { clean: false, inner: val };
    }
    const items = Array.from(val);
    if (items.length === 1) {
      return { clean: true, inner: items[0] };
    }
    return { clean: true, inner: val };
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return { clean: false, inner: val };
    }
    if (val.length === 1) {
      return { clean: true, inner: val[0] };
    }
    return { clean: true, inner: val };
  }
  return { clean: true, inner: val };
}

export function unwrapCleanSingleCollection(
  val: unknown,
): { ok: true; value: unknown } | { ok: false } {
  let curr = val;
  while (isSetObject(curr) || Array.isArray(curr)) {
    const check = isCleanSingleWrapper(curr);
    if (!check.clean) {
      return { ok: false };
    }
    if (check.inner === curr) {
      return { ok: true, value: curr };
    }
    curr = check.inner;
  }
  return { ok: true, value: curr };
}

export function hasUnsafeStrictNestedValue(
  val: unknown,
  seen = new WeakSet(),
  rejectBigInt = false,
  rejectNonFinite = true,
): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (rejectBigInt && typeof val === "bigint") {
    return true;
  }
  if (rejectNonFinite && typeof val === "number" && !Number.isFinite(val)) {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isSetObject(val)) {
    if (
      rejectBigInt ||
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (
        hasUnsafeStrictNestedValue(item, seen, rejectBigInt, rejectNonFinite)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapObject(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) =>
      hasUnsafeStrictNestedValue(item, seen, rejectBigInt, rejectNonFinite),
    );
    seen.delete(val);
    return dirty;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  seen.add(val);
  const dirty = Object.values(val).some((v) =>
    hasUnsafeStrictNestedValue(v, seen, rejectBigInt, rejectNonFinite),
  );
  seen.delete(val);
  return dirty;
}

/**
 * Validate a column leaf value inside `additionalData` or GeoJSON `Feature.properties`.
 * Preserves clean binary buffers/views (`Buffer`, `ArrayBuffer`, `Uint8Array`) and valid `Date`
 * instances supported by `processAdditionalData` while rejecting non-byte TypedArrays, `DataView`,
 * custom classes, Symbol keys, dirty containers, circular refs, non-finite numbers, and
 * prototype-pollution own properties.
 */
function hasUnsafeColumnValue(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val === "number") {
    return !Number.isFinite(val);
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isDateObject(val)) {
    const timeVal =
      val instanceof Date ? val.getTime() : Date.prototype.getTime.call(val);
    return (
      Object.keys(val).length > 0 ||
      Object.getOwnPropertySymbols(val).length > 0 ||
      hasForbiddenContainerKey(val) ||
      Number.isNaN(timeVal)
    );
  }
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    Object.prototype.toString.call(val) === "[object Uint8Array]"
  ) {
    return (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0 ||
      hasForbiddenContainerKey(val)
    );
  }
  if (isArrayBuffer(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0 ||
      hasForbiddenContainerKey(val)
    );
  }
  if (ArrayBuffer.isView(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasUnsafeStrictNestedValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  seen.add(val);
  const dirty = Object.values(val).some((v) =>
    hasUnsafeStrictNestedValue(v, seen),
  );
  seen.delete(val);
  return dirty;
}

export function hasUnsafeColumnRecord(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val === "object" && val !== null) {
    if (seen.has(val)) {
      return true;
    }
  }
  if (isMapObject(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenContainerKey(val)
    ) {
      return true;
    }
    seen.add(val);
    for (const v of val.values()) {
      if (hasUnsafeColumnValue(v, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  seen.add(val);
  const dirty = Object.values(val).some((v) => hasUnsafeColumnValue(v, seen));
  seen.delete(val);
  return dirty;
}

export function hasUnsafeAdditionalDataInput(val: unknown): boolean {
  const unwrapped = unwrapCleanSingleCollection(val);
  if (!unwrapped.ok) {
    return true;
  }
  const inner = unwrapped.value;
  if (typeof inner === "symbol" || typeof inner === "function") {
    return true;
  }
  if (typeof inner !== "object" || inner === null) {
    return false;
  }
  if (isSetObject(inner)) {
    return (
      hasExtraContainerProperties(inner, false) || Array.from(inner).length > 0
    );
  }
  if (Array.isArray(inner)) {
    if (inner.length === 0) {
      return false;
    }
    return hasUnsafeStrictNestedValue(inner);
  }
  return hasUnsafeColumnRecord(inner);
}

function hasUnsafeGeoFeatureObject(
  feature: Record<string, unknown>,
  seen: WeakSet<object>,
  rejectBigIntAndNonFinite = false,
): boolean {
  if (
    seen.has(feature) ||
    !isPlainZeroArgObject(feature) ||
    Object.getOwnPropertySymbols(feature).length > 0 ||
    hasForbiddenContainerKey(feature)
  ) {
    return true;
  }
  seen.add(feature);
  for (const [k, v] of Object.entries(feature)) {
    if (k === "properties") {
      if (v !== null && v !== undefined && typeof v === "object") {
        if (isMapObject(v) && rejectBigIntAndNonFinite) {
          seen.delete(feature);
          return true;
        }
        if (hasUnsafeColumnRecord(v, seen)) {
          seen.delete(feature);
          return true;
        }
      } else if (
        typeof v === "symbol" ||
        typeof v === "function" ||
        (rejectBigIntAndNonFinite && typeof v === "bigint")
      ) {
        seen.delete(feature);
        return true;
      }
    } else if (
      hasUnsafeStrictNestedValue(v, seen, rejectBigIntAndNonFinite)
    ) {
      seen.delete(feature);
      return true;
    }
  }
  seen.delete(feature);
  return false;
}

function hasUnsafeGeoRecord(
  obj: Record<string, unknown>,
  rejectBigIntAndNonFinite: boolean,
): boolean {
  const seen = new WeakSet();
  if (obj["type"] === "Feature") {
    return hasUnsafeGeoFeatureObject(obj, seen, rejectBigIntAndNonFinite);
  }
  if (obj["type"] === "FeatureCollection") {
    seen.add(obj);
    for (const [k, v] of Object.entries(obj)) {
      if (k === "features" && Array.isArray(v)) {
        if (
          seen.has(v) ||
          hasExtraContainerProperties(v, true) ||
          Object.getOwnPropertySymbols(v).length > 0
        ) {
          seen.delete(obj);
          return true;
        }
        seen.add(v);
        for (const item of v) {
          if (isPlainZeroArgObject(item)) {
            if (
              hasUnsafeGeoFeatureObject(item, seen, rejectBigIntAndNonFinite)
            ) {
              seen.delete(v);
              seen.delete(obj);
              return true;
            }
          } else if (
            hasUnsafeStrictNestedValue(item, seen, rejectBigIntAndNonFinite)
          ) {
            seen.delete(v);
            seen.delete(obj);
            return true;
          }
        }
        seen.delete(v);
      } else if (
        hasUnsafeStrictNestedValue(v, seen, rejectBigIntAndNonFinite)
      ) {
        seen.delete(obj);
        return true;
      }
    }
    seen.delete(obj);
    return false;
  }
  return hasUnsafeStrictNestedValue(obj, seen, rejectBigIntAndNonFinite);
}

export function hasUnsafeGeoDataInput(val: unknown): boolean {
  const unwrapped = unwrapCleanSingleCollection(val);
  if (!unwrapped.ok) {
    return true;
  }
  const inner = unwrapped.value;
  if (typeof inner === "symbol" || typeof inner === "function") {
    return true;
  }
  if (typeof inner !== "object" || inner === null) {
    return false;
  }
  if (isSetObject(inner)) {
    return (
      hasExtraContainerProperties(inner, false) ||
      Object.getOwnPropertySymbols(inner).length > 0 ||
      Array.from(inner).length > 0
    );
  }
  if (Array.isArray(inner)) {
    return hasUnsafeStrictNestedValue(inner);
  }
  if (
    !isPlainZeroArgObject(inner) ||
    Object.getOwnPropertySymbols(inner).length > 0 ||
    hasForbiddenContainerKey(inner)
  ) {
    return true;
  }
  return hasUnsafeGeoRecord(inner, false);
}

/**
 * Direct MCP validation for GeoJSON `data` object/string values:
 * rejects containers (`Array`/`Set`/`Map`), non-plain objects, circular refs,
 * `BigInt`/non-finite numbers in geometry members, `Symbol` keys, and
 * prototype-pollution own properties while preserving binary/Date column leaf values
 * inside `Feature.properties`.
 */
export function hasUnsafeDirectGeoDataInput(val: unknown): boolean {
  if (typeof val === "string") {
    return false;
  }
  if (typeof val !== "object" || val === null) {
    return true;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  return hasUnsafeGeoRecord(val, true);
}
