/**
 * db-mcp - Shared Geo Normalization Helpers
 *
 * Runtime container guards, coordinate tuple parsers, and SQL condition
 * heuristics shared across geo positional normalizers.
 */

import { splitQuotedCommaColumns } from "../../../../adapters/sqlite/schemas/geo.js";
import { maskSqlQuotedSegments } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { DECIMAL_COORD_STR_REGEX, toGeoRecordOrNull } from "./distance.js";

export const isGeoNumericLikeStr = (s: string): boolean =>
  /^\s*[-+]?(?:(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|0[xXbBoO][0-9a-fA-F]+|Infinity)\s*$/i.test(
    s,
  );

export const isGeoSetLike = (val: unknown): val is Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]");

export const isGeoMapLike = (
  val: unknown,
): val is ReadonlyMap<unknown, unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]");

export const isGeoNumericTypedArray = (
  val: unknown,
): val is ArrayLike<number | bigint> & Iterable<number | bigint> =>
  ArrayBuffer.isView(val) &&
  !(val instanceof DataView) &&
  !(val instanceof Uint8Array) &&
  !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
  Symbol.iterator in val &&
  typeof val[Symbol.iterator] === "function" &&
  "length" in val &&
  typeof val.length === "number";

export const toGeoCollectionArray = (val: unknown): unknown[] | null => {
  if (Array.isArray(val)) {
    const items: unknown[] = val;
    return items;
  }
  if (isGeoSetLike(val)) {
    return Array.from(val);
  }
  return null;
};

export const toGeoCoordPairArr = (val: unknown): unknown[] | null => {
  const colArr = toGeoCollectionArray(val);
  if (colArr !== null) return colArr;
  if (typeof val === "string") {
    const trimmed = val.trim();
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
    } else if (trimmed.includes(",")) {
      const split = splitQuotedCommaColumns(trimmed);
      if (split.length === 2) return split;
    }
  }
  return null;
};

export const isGeoCoordTupleArg = (val: unknown): boolean => {
  const arr = toGeoCoordPairArr(val);
  return (
    arr !== null &&
    arr.length === 2 &&
    typeof arr[0] === "string" &&
    typeof arr[1] === "string" &&
    !isGeoNumericLikeStr(arr[0]) &&
    !isGeoNumericLikeStr(arr[1])
  );
};

export const unwrapGeoSingleCol = (
  val: unknown,
  includeTypedArray: boolean,
): unknown => {
  if (Array.isArray(val) && val.length === 1) return val[0];
  if (isGeoSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 1) return arr[0];
  }
  if (includeTypedArray && isGeoNumericTypedArray(val)) {
    const arr = Array.from(val);
    if (arr.length === 1) return arr[0];
  }
  return val;
};

export const isGeoNonNumericColStr = (
  val: unknown,
  includeTypedArray: boolean,
): boolean => {
  const u = unwrapGeoSingleCol(val, includeTypedArray);
  return (
    typeof u === "string" &&
    u.trim() !== "" &&
    !isGeoNumericLikeStr(u) &&
    !isGeoCoordTupleArg(val)
  );
};

export const hasGeoCoordColInRecord = (
  val: unknown,
  arg1: unknown,
): boolean => {
  const rec = toGeoRecordOrNull(val);
  return (
    rec !== null &&
    ("latColumn" in rec ||
      "lat_column" in rec ||
      "latCol" in rec ||
      "lat_col" in rec ||
      "latitudeColumn" in rec ||
      "latitude_column" in rec ||
      "coordColumns" in rec ||
      "coord_columns" in rec ||
      "coordinates" in rec ||
      "coords" in rec ||
      "lat" in rec ||
      "latitude" in rec ||
      (typeof arg1 === "string" &&
        arg1.includes(".") &&
        ("lonColumn" in rec ||
          "lon_column" in rec ||
          "lonCol" in rec ||
          "lon_col" in rec ||
          "lngCol" in rec ||
          "lng_col" in rec ||
          "lngColumn" in rec ||
          "lng_column" in rec ||
          "longitudeColumn" in rec ||
          "longitude_column" in rec ||
          "lon" in rec ||
          "lng" in rec ||
          "longitude" in rec)))
  );
};

export const isGeoSqlCondStr = (s: string): boolean => {
  const t = s.trim();
  if (t.startsWith("{") || /^\[\s*(?:\{|\])/.test(t)) {
    return true;
  }
  if (t.startsWith("[") && t.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(t);
      if (Array.isArray(parsed)) {
        return parsed.length === 0 || parsed.some((item) => isRecord(item));
      }
    } catch {
      // Fall through to unquoted SQL operator check
    }
  }
  const unquoted = maskSqlQuotedSegments(t, " ");
  return /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(unquoted);
};

export const isCommaDecimalCoordTuple = (
  trimmed: string,
  expectedLength: number,
): boolean => {
  if (!trimmed.includes(",")) return false;
  const parts = trimmed.split(",").map((p) => p.trim());
  return (
    parts.length === expectedLength &&
    parts.every((p) =>
      DECIMAL_COORD_STR_REGEX.test(p.replace(/^["'`]+|["'`]+$/g, "").trim()),
    )
  );
};

export const stripGeoToken = (val: unknown): string =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
    : "";

export const isStringCollection = (val: unknown): boolean => {
  const arr = toGeoCollectionArray(val);
  if (arr === null) return false;
  return arr.every((item) => typeof item === "string");
};
