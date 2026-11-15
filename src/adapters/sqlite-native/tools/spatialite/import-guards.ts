import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../codemode/normalization/primitives.js";
import { isArrayBuffer } from "../../../../utils/type-guards.js";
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

export function hasUnsafeStrictNestedValue(val: unknown): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (isSetObject(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    for (const item of val) {
      if (hasUnsafeStrictNestedValue(item)) {
        return true;
      }
    }
    return false;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    return val.some((item) => hasUnsafeStrictNestedValue(item));
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  return Object.values(val).some((v) => hasUnsafeStrictNestedValue(v));
}

/**
 * Validate a column leaf value inside `additionalData` or GeoJSON `Feature.properties`.
 * Preserves binary buffers/views (`Buffer`, `ArrayBuffer`, `Uint8Array`) and `Date`
 * instances supported by `processAdditionalData` while rejecting custom classes,
 * Symbol keys, dirty containers, and prototype-pollution own properties.
 */
function hasUnsafeColumnValue(val: unknown): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (
    Buffer.isBuffer(val) ||
    isArrayBuffer(val) ||
    ArrayBuffer.isView(val) ||
    isDateObject(val)
  ) {
    return (
      Object.getOwnPropertySymbols(val).length > 0 ||
      hasForbiddenContainerKey(val)
    );
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    return val.some((item) => hasUnsafeStrictNestedValue(item));
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  return Object.values(val).some((v) => hasUnsafeStrictNestedValue(v));
}

export function hasUnsafeColumnRecord(val: unknown): boolean {
  if (isMapObject(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenContainerKey(val)
    ) {
      return true;
    }
    for (const v of val.values()) {
      if (hasUnsafeColumnValue(v)) {
        return true;
      }
    }
    return false;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  return Object.values(val).some((v) => hasUnsafeColumnValue(v));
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

function hasUnsafeGeoFeatureObject(feature: Record<string, unknown>): boolean {
  if (
    !isPlainZeroArgObject(feature) ||
    Object.getOwnPropertySymbols(feature).length > 0 ||
    hasForbiddenContainerKey(feature)
  ) {
    return true;
  }
  for (const [k, v] of Object.entries(feature)) {
    if (k === "properties") {
      if (v !== null && v !== undefined && typeof v === "object") {
        if (hasUnsafeColumnRecord(v)) {
          return true;
        }
      } else if (typeof v === "symbol" || typeof v === "function") {
        return true;
      }
    } else if (hasUnsafeStrictNestedValue(v)) {
      return true;
    }
  }
  return false;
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
  if (inner["type"] === "Feature") {
    return hasUnsafeGeoFeatureObject(inner);
  }
  if (inner["type"] === "FeatureCollection") {
    for (const [k, v] of Object.entries(inner)) {
      if (k === "features" && Array.isArray(v)) {
        if (
          hasExtraContainerProperties(v, true) ||
          Object.getOwnPropertySymbols(v).length > 0
        ) {
          return true;
        }
        for (const item of v) {
          if (isPlainZeroArgObject(item)) {
            if (hasUnsafeGeoFeatureObject(item)) {
              return true;
            }
          } else if (hasUnsafeStrictNestedValue(item)) {
            return true;
          }
        }
      } else if (hasUnsafeStrictNestedValue(v)) {
        return true;
      }
    }
    return false;
  }
  return hasUnsafeStrictNestedValue(inner);
}
