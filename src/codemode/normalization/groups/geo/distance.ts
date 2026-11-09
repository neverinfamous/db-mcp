/**
 * db-mcp - Geo Distance Positional Normalizer & Shared Geo Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export const DECIMAL_COORD_STR_REGEX =
  /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/;

export function toGeoRecordOrNull(v: unknown): Record<string, unknown> | null {
  if (
    v instanceof Map ||
    Object.prototype.toString.call(v) === "[object Map]"
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of v as Iterable<[unknown, unknown]>) {
      out[String(k)] = val;
    }
    return out;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isRecord(parsed)) return parsed;
      } catch {
        // ignore
      }
    }
  }
  return isRecord(v) ? v : null;
}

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
    const toPointCollectionArr = (v: unknown): unknown[] | null => {
      if (Array.isArray(v)) return v as unknown[];
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        return Array.from(v as Iterable<unknown>);
      }
      if (
        ArrayBuffer.isView(v) &&
        !(v instanceof DataView) &&
        !(v instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
      ) {
        return Array.from(v as unknown as ArrayLike<unknown>);
      }
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (Array.isArray(parsed)) return parsed as unknown[];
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
    const isScalarCoord = (v: unknown): boolean =>
      typeof v === "number" || typeof v === "bigint" || typeof v === "string";
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      const arr = toPointCollectionArr(pt);
      if (
        arr !== null &&
        arr.length >= 2 &&
        isScalarCoord(arr[0]) &&
        isScalarCoord(arr[1])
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
    const camelCopyRecord = (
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
    const coll0 = toPointCollectionArr(args[0]);
    const rec1 = toGeoRecordOrNull(args[1]);
    if (
      args.length === 2 &&
      coll0 !== null &&
      ((coll0.length >= 2 &&
        extractPt(coll0[0]) !== null &&
        extractPt(coll0[1]) !== null) ||
        (coll0.length >= 4 &&
          isScalarCoord(coll0[0]) &&
          isScalarCoord(coll0[1]) &&
          isScalarCoord(coll0[2]) &&
          isScalarCoord(coll0[3]))) &&
      (typeof args[1] === "string" ||
        Array.isArray(args[1]) ||
        args[1] instanceof Set ||
        Object.prototype.toString.call(args[1]) === "[object Set]" ||
        rec1 !== null)
    ) {
      const out: Record<string, unknown> = { points: coll0 };
      if (rec1 !== null) {
        Object.assign(out, camelCopyRecord(rec1));
      } else if (args[1] !== undefined) {
        out["unit"] = args[1];
      }
      return out;
    }
    const pt1 = extractPt(args[0]);
    const pt2 = extractPt(args[1]);
    if (pt1 && pt2) {
      const out: Record<string, unknown> = {
        lat1: pt1[0],
        lon1: pt1[1],
        lat2: pt2[0],
        lon2: pt2[1],
      };
      const rec2 = toGeoRecordOrNull(args[2]);
      if (rec2 !== null) {
        Object.assign(out, camelCopyRecord(rec2));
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
        args[1] instanceof Set ||
        Object.prototype.toString.call(args[1]) === "[object Set]")
    ) {
      return { ...camelCopyRecord(rec0), unit: args[1] };
    }
    if (args.length === 2 && rec0 !== null && rec1 !== null) {
      return { ...camelCopyRecord(rec0), ...camelCopyRecord(rec1) };
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
