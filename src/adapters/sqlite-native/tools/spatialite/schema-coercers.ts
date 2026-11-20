/**
 * SpatiaLite Schema Coercers & Enum Constants
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";

export const coerceSingleString = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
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
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceNumber(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceNumber(val[0]);
    return val;
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    const arr = Array.from(val as unknown as ArrayLike<unknown>);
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
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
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
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries((val as Map<unknown, unknown>).entries());
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>);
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

const COLUMN_ITEM_NAME_KEYS = [
  "name", "column", "col", "field", "columnName", "column_name", "colName", "col_name",
] as const;
const COLUMN_ITEM_TYPE_KEYS = [
  "type", "dataType", "dtype", "data_type", "colType", "col_type",
  "columnType", "column_type", "kind", "sqlType", "sql_type",
] as const;
const COLUMN_ITEM_ALL_KEYS = new Set<string>([
  ...COLUMN_ITEM_NAME_KEYS,
  ...COLUMN_ITEM_TYPE_KEYS,
]);

export function splitColumnDefStrings(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of input) {
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")" && depth > 0) {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
}

export const AdditionalColumnItemSchema = z.preprocess(
  (raw: unknown): unknown => {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx > 0) {
        return {
          name: trimmed.slice(0, spaceIdx).trim(),
          type: trimmed.slice(spaceIdx + 1).trim(),
        };
      }
      return { name: trimmed, type: "TEXT" };
    }
    if (
      Array.isArray(raw) &&
      raw.length >= 1 &&
      raw.length <= 2 &&
      typeof raw[0] === "string" &&
      (raw.length === 1 ||
        typeof raw[1] === "string" ||
        raw[1] === null ||
        raw[1] === undefined)
    ) {
      return {
        name: raw[0],
        type:
          typeof raw[1] === "string" && raw[1].trim() !== ""
            ? raw[1]
            : "TEXT",
      };
    }
    if (
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw) &&
      Object.prototype.toString.call(raw) === "[object Object]"
    ) {
      const record: Record<string, unknown> = { ...raw };
      if (
        !("name" in record) ||
        record["name"] === undefined ||
        record["name"] === null
      ) {
        for (const k of COLUMN_ITEM_NAME_KEYS) {
          if (k in record && record[k] !== undefined && record[k] !== null) {
            record["name"] = record[k];
            break;
          }
        }
      }
      if (
        !("type" in record) ||
        record["type"] === undefined ||
        record["type"] === null
      ) {
        for (const k of COLUMN_ITEM_TYPE_KEYS) {
          if (k in record && record[k] !== undefined && record[k] !== null) {
            record["type"] = record[k];
            break;
          }
        }
      }
      if (
        record["type"] === null ||
        (typeof record["type"] === "string" && record["type"].trim() === "")
      ) {
        Reflect.deleteProperty(record, "type");
      }
      return record;
    }
    return raw;
  },
  z.object({
    name: z.string().describe("Column name"),
    type: z.preprocess(
      (val: unknown): unknown =>
        val === null || (typeof val === "string" && val.trim() === "")
          ? undefined
          : val,
      z.string().optional().default("TEXT").describe("Column data type"),
    ),
  }),
);

const UNSAFE_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasUnsafeParsedAdditionalCols(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (
    Object.getOwnPropertyNames(val).some((k) => UNSAFE_JSON_KEYS.has(k))
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    seen.add(val);
    const dirty = val.some((item) => hasUnsafeParsedAdditionalCols(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.values(val).some((v) =>
    hasUnsafeParsedAdditionalCols(v, seen),
  );
  seen.delete(val);
  return dirty;
}

export const coerceAdditionalColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return coerceAdditionalColumns(Array.from(val as Iterable<unknown>));
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Array.from((val as Map<unknown, unknown>).entries()).map(
      ([k, v]: [unknown, unknown]) =>
        typeof v === "object" && v !== null && !Array.isArray(v)
          ? v
          : {
              name: typeof k === "string" ? k : String(k),
              type:
                typeof v === "string" && v.trim() === ""
                  ? "TEXT"
                  : (v ?? "TEXT"),
            },
    );
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (hasUnsafeParsedAdditionalCols(parsed)) {
          return Symbol.for("db-mcp.invalid-spatial-direct-input");
        }
        return coerceAdditionalColumns(parsed);
      } catch {
        // Fall through to comma-split
      }
    }
    return splitColumnDefStrings(trimmed);
  }
  if (
    typeof val === "object" &&
    !Array.isArray(val) &&
    Object.prototype.toString.call(val) === "[object Object]"
  ) {
    const record = val as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return [];
    const hasNameKey = COLUMN_ITEM_NAME_KEYS.some(
      (k) => k in record && typeof record[k] === "string",
    );
    if (hasNameKey && keys.every((k) => COLUMN_ITEM_ALL_KEYS.has(k))) {
      return [record];
    }
    if (
      keys.every(
        (k) =>
          typeof record[k] === "string" ||
          record[k] === null ||
          record[k] === undefined,
      )
    ) {
      return keys.map((name) => {
        const rawType = record[name];
        return {
          name,
          type:
            typeof rawType === "string" && rawType.trim() !== ""
              ? rawType
              : "TEXT",
        };
      });
    }
  }
  return val;
};

/**
 * Coerce object-typed GeoJSON to JSON string for SpatiaLite import/transform.
 */
export const coerceGeometryData = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1) return coerceGeometryData(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 1) return coerceGeometryData(val[0]);
    return val;
  }
  if (
    typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Object]" &&
    !Buffer.isBuffer(val) &&
    !ArrayBuffer.isView(val)
  ) {
    try {
      return JSON.stringify(val, (_k, v: unknown) => {
        if (typeof v === "bigint") {
          const num = Number(v);
          return Number.isSafeInteger(num) ? num : v.toString();
        }
        return v;
      });
    } catch {
      return val;
    }
  }
  return val;
};
