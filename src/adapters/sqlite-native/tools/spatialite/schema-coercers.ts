/**
 * SpatiaLite Schema Coercers & Enum Constants
 */

import {
  AdditionalColumnItemSchema,
  coerceAdditionalColumns,
  coerceGeometryData,
  isMapLike,
  isSetLike,
  splitColumnDefStrings,
} from "./schema-column-coercers.js";

export {
  AdditionalColumnItemSchema,
  coerceAdditionalColumns,
  coerceGeometryData,
  splitColumnDefStrings,
};

function isNumericTypedArrayLike(val: unknown): val is ArrayLike<unknown> {
  return (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  );
}

export const coerceSingleString = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceSingleString(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceSingleString(val[0]);
    return val;
  }
  return val;
};

export const coerceOptionalString = (val: unknown): unknown => {
  const coerced = coerceSingleString(val);
  if (typeof coerced === "string" && coerced.trim() === "") return undefined;
  return coerced;
};

/**
 * Coerce string-typed numbers to actual numbers, rejecting hex/binary/octal literals.
 */
export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceNumber(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceNumber(val[0]);
    return val;
  }
  if (isNumericTypedArrayLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceNumber(arr[0]);
    return val;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const unquoted =
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
        ? trimmed.slice(1, -1).trim()
        : trimmed;
    if (unquoted === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(unquoted)) {
      return val;
    }
    const num = Number(unquoted);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

/**
 * Coerce string-typed booleans to actual booleans.
 * Returns undefined for empty strings so the schema default kicks in.
 */
export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    const arr = Array.from(val);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceBoolean(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceBoolean(val[0]);
    return val;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const unquoted =
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
        ? trimmed.slice(1, -1).trim().toLowerCase()
        : trimmed.toLowerCase();
    if (unquoted === "") return undefined;
    if (
      unquoted === "true" ||
      unquoted === "1" ||
      unquoted === "yes" ||
      unquoted === "on"
    ) {
      return true;
    }
    if (
      unquoted === "false" ||
      unquoted === "0" ||
      unquoted === "no" ||
      unquoted === "off"
    ) {
      return false;
    }
  }
  return val;
};

/**
 * Coerce Set, Map, numeric TypedArrays, and JSON strings into bind parameter arrays/records.
 */
export const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return Object.fromEntries(val.entries());
  }
  if (isNumericTypedArrayLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || /^(['"`])\s*\1$/.test(trimmed)) {
      return undefined;
    }
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for params
      }
    }
  }
  return val;
};

export const VALID_GEOMETRY_TYPES = [
  "POINT", "LINESTRING", "POLYGON", "MULTIPOINT",
  "MULTILINESTRING", "MULTIPOLYGON", "GEOMETRY", "GEOMETRYCOLLECTION",
] as const;
export const VALID_ANALYSIS_TYPES = [
  "nearest_neighbor", "point_in_polygon", "distance_matrix", "spatial_extent",
] as const;
export const VALID_INDEX_ACTIONS = ["create", "drop", "check"] as const;
export const VALID_FORMATS = ["wkt", "geojson"] as const;
export const VALID_OPERATIONS = [
  "buffer", "intersection", "union", "difference", "centroid", "envelope", "simplify",
] as const;

export const VALID_COLUMN_TYPES = [
  "TEXT", "INTEGER", "INT", "BIGINT", "SMALLINT", "TINYINT",
  "REAL", "FLOAT", "DOUBLE", "DECIMAL", "NUMBER", "BLOB", "NUMERIC",
  "VARCHAR", "NVARCHAR", "CHAR", "CLOB", "BOOLEAN", "BOOL",
  "DATE", "DATETIME", "TIMESTAMP", "JSON", "JSONB", "UUID", "ANY",
] as const;
