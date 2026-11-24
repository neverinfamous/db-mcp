/**
 * SpatiaLite Column & Geometry Coercers
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

export function isSetLike(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

export function isMapLike(val: unknown): val is Map<unknown, unknown> {
  return (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  );
}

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

function normalizeColumnObjectAliases(raw: object): Record<string, unknown> {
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

function preprocessAdditionalColumnItem(raw: unknown): unknown {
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
    return normalizeColumnObjectAliases(raw);
  }
  return raw;
}

export const AdditionalColumnItemSchema = z.preprocess(
  preprocessAdditionalColumnItem,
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

function coerceAdditionalColumnsRecord(
  record: Record<string, unknown>,
  fallback: unknown,
): unknown {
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
  return fallback;
}

export const coerceAdditionalColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    return coerceAdditionalColumns(Array.from(val));
  }
  if (isMapLike(val)) {
    return Array.from(val.entries()).map(([k, v]: [unknown, unknown]) =>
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
    isRecord(val) &&
    !Array.isArray(val) &&
    Object.prototype.toString.call(val) === "[object Object]"
  ) {
    return coerceAdditionalColumnsRecord(val, val);
  }
  return val;
};

/**
 * Coerce object-typed GeoJSON to JSON string for SpatiaLite import/transform.
 */
export const coerceGeometryData = (val: unknown): unknown => {
  if (isSetLike(val)) {
    const arr = Array.from(val);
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
