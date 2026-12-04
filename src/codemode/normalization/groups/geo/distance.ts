/**
 * db-mcp - Geo Distance Positional Normalizer & Shared Geo Helpers
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export const DECIMAL_COORD_STR_REGEX =
  /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;

const FORBIDDEN_GEO_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const hasForbiddenGeoOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((k) => FORBIDDEN_GEO_OWN_KEYS.has(k));

const isDistanceSet = (v: unknown): v is Iterable<unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Set || Object.prototype.toString.call(v) === "[object Set]");

const isDistanceMap = (v: unknown): v is ReadonlyMap<unknown, unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Map || Object.prototype.toString.call(v) === "[object Map]");

const isDistanceNumericTypedArray = (
  v: unknown,
): v is Iterable<number | bigint> =>
  ArrayBuffer.isView(v) &&
  !(v instanceof DataView) &&
  !(v instanceof Uint8Array) &&
  !(typeof Buffer !== "undefined" && Buffer.isBuffer(v)) &&
  Symbol.iterator in v &&
  typeof v[Symbol.iterator] === "function";

export function toGeoRecordOrNull(v: unknown): Record<string, unknown> | null {
  if (isDistanceMap(v)) {
    if (hasExtraContainerProperties(v, false)) {
      return null;
    }
    const out: Record<string, unknown> = {};
    for (const [k, val] of v) {
      if (
        typeof k === "symbol" ||
        typeof k === "function" ||
        (typeof k === "object" && k !== null)
      ) {
        return null;
      }
      const keyStr = String(k);
      if (FORBIDDEN_GEO_OWN_KEYS.has(keyStr)) {
        return null;
      }
      Object.defineProperty(out, keyStr, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainZeroArgObject(parsed) && !hasForbiddenGeoOwnKeys(parsed)) {
          return parsed;
        }
      } catch {
        // ignore
      }
    }
  }
  return isPlainZeroArgObject(v) && !hasForbiddenGeoOwnKeys(v) ? v : null;
}

const isScalarGeoCoord = (v: unknown): boolean =>
  typeof v === "number" || typeof v === "bigint" || typeof v === "string";

const toPointCollectionArr = (v: unknown): unknown[] | null => {
  if (Array.isArray(v)) {
    if (hasExtraContainerProperties(v, true) || hasForbiddenGeoOwnKeys(v)) {
      return null;
    }
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) return null;
    }
    const items: unknown[] = v;
    return items;
  }
  if (isDistanceSet(v)) {
    if (
      typeof v !== "object" ||
      v === null ||
      hasExtraContainerProperties(v, false) ||
      hasForbiddenGeoOwnKeys(v)
    ) {
      return null;
    }
    return Array.from(v);
  }
  if (isDistanceNumericTypedArray(v)) {
    if (hasExtraContainerProperties(v, true) || hasForbiddenGeoOwnKeys(v)) {
      return null;
    }
    return Array.from(v);
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const items: unknown[] = parsed;
          return items;
        }
      } catch {
        // fall through
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed.split(",").map((p) => p.trim());
      if (
        parts.length >= 2 &&
        parts.every((p) =>
          DECIMAL_COORD_STR_REGEX.test(
            p.replace(/^["'`]+|["'`]+$/g, "").trim(),
          ),
        )
      ) {
        return parts;
      }
    }
  }
  return null;
};

const extractGeoPoint = (pt: unknown): [unknown, unknown] | null => {
  const arr = toPointCollectionArr(pt);
  if (
    arr !== null &&
    arr.length >= 2 &&
    isScalarGeoCoord(arr[0]) &&
    isScalarGeoCoord(arr[1])
  ) {
    return [arr[0], arr[1]];
  }
  const ptRec = toGeoRecordOrNull(pt);
  if (ptRec !== null) {
    const lat = ptRec["lat"] ?? ptRec["latitude"];
    const lon = ptRec["lon"] ?? ptRec["lng"] ?? ptRec["longitude"];
    if (lat !== undefined || lon !== undefined) return [lat, lon];
  }
  return null;
};

const camelCopyGeoRecord = (
  rec: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    const camelKey = k.replace(/_([a-z0-9])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    out[camelKey] = v;
  }
  return out;
};

const resolveGeoDistanceArgs = (
  args: unknown[],
): Record<string, unknown> | undefined => {
  const coll0 = toPointCollectionArr(args[0]);
  const rec1 = toGeoRecordOrNull(args[1]);
  if (
    args.length === 2 &&
    coll0 !== null &&
    ((coll0.length >= 2 &&
      extractGeoPoint(coll0[0]) !== null &&
      extractGeoPoint(coll0[1]) !== null) ||
      (coll0.length >= 4 &&
        isScalarGeoCoord(coll0[0]) &&
        isScalarGeoCoord(coll0[1]) &&
        isScalarGeoCoord(coll0[2]) &&
        isScalarGeoCoord(coll0[3]))) &&
    (typeof args[1] === "string" ||
      Array.isArray(args[1]) ||
      isDistanceSet(args[1]) ||
      rec1 !== null)
  ) {
    const out: Record<string, unknown> = { points: coll0 };
    if (rec1 !== null) {
      Object.assign(out, camelCopyGeoRecord(rec1));
    } else if (args[1] !== undefined) {
      out["unit"] = args[1];
    }
    return out;
  }
  const pt1 = extractGeoPoint(args[0]);
  const pt2 = extractGeoPoint(args[1]);
  if (pt1 && pt2) {
    const out: Record<string, unknown> = {
      lat1: pt1[0],
      lon1: pt1[1],
      lat2: pt2[0],
      lon2: pt2[1],
    };
    const rec2 = toGeoRecordOrNull(args[2]);
    if (rec2 !== null) {
      Object.assign(out, camelCopyGeoRecord(rec2));
    } else if (args[2] !== undefined) {
      out["unit"] = args[2];
    }
    return out;
  }
  const rec0 = toGeoRecordOrNull(args[0]);
  if (
    args.length === 2 &&
    rec0 !== null &&
    (typeof args[1] === "string" ||
      Array.isArray(args[1]) ||
      isDistanceSet(args[1]))
  ) {
    return { ...camelCopyGeoRecord(rec0), unit: args[1] };
  }
  if (args.length === 2 && rec0 !== null && rec1 !== null) {
    return { ...camelCopyGeoRecord(rec0), ...camelCopyGeoRecord(rec1) };
  }
  return undefined;
};

export function normalizeGeoDistance(
  state: PositionalNormalizationState,
  methodName: string,
  _scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args, effectiveParamMapping } = state;
  if (
    groupName === "geo" &&
    (methodName === "distance" ||
      methodName === "dist" ||
      methodName === "geoDistance") &&
    args.length >= 2
  ) {
    const resolved = resolveGeoDistanceArgs(args);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
