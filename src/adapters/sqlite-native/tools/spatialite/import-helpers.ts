/**
 * SpatiaLite Import Validation & Data Processing Helpers
 */

import { isArrayBuffer } from "../../../../utils/type-guards.js";
import { resolveSpatialColumn } from "./identifiers.js";
import {
  hasForbiddenJsonKeys,
  mergeAdditionalData,
  parseGeoJsonFeatures,
  sanitizeGeoJsonGeometry,
  VALID_GEOJSON_GEOMETRY_TYPES,
  type GeoJsonFeatureToImport,
} from "./import-geojson-helpers.js";

export {
  VALID_GEOJSON_GEOMETRY_TYPES,
  hasForbiddenJsonKeys,
  mergeAdditionalData,
  sanitizeGeoJsonGeometry,
  parseGeoJsonFeatures,
};
export type { GeoJsonFeatureToImport };

export const VALID_WKT_TYPES = [
  "POINT",
  "LINESTRING",
  "POLYGON",
  "MULTIPOINT",
  "MULTILINESTRING",
  "MULTIPOLYGON",
  "GEOMETRYCOLLECTION",
  "CIRCULARSTRING",
  "COMPOUNDCURVE",
  "CURVEPOLYGON",
  "MULTICURVE",
  "MULTISURFACE",
  "POLYHEDRALSURFACE",
  "TRIANGLE",
  "TIN",
] as const;

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

/**
 * Normalize ISO SQL/MM 3D/4D WKT dimension tokens (`POINT Z(...)`, `POINT ZM(...)`, `POINT M(...)`)
 * to PostGIS EWKT syntax expected by SpatiaLite's `GeomFromEWKT`.
 */
export function normalizeEwktDimensions(wktBody: string): string {
  let normalized = wktBody
    .replace(
      /\b(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)(?:\s+ZM|ZM|\s+Z|Z)\s*\(/gi,
      "$1(",
    )
    .replace(
      /\b(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s+M\s*\(/gi,
      "$1M(",
    );
  if (
    /\bGEOMETRYCOLLECTION\s*\(/i.test(normalized) &&
    /\b(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)M\s*\(/i.test(
      normalized,
    )
  ) {
    normalized = normalized.replace(/\b(GEOMETRYCOLLECTION)\s*\(/gi, "$1M(");
  }
  return normalized;
}

const WKT_NUM_RE = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";
const WKT_IMPLICIT_3D_RE = new RegExp(
  `\\b(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)\\s*(\\(+\\s*${WKT_NUM_RE}\\s+${WKT_NUM_RE}\\s+${WKT_NUM_RE}(?:\\s+(${WKT_NUM_RE}))?\\s*[,)])`,
  "gi",
);

/**
 * Normalize 3D/4D coordinate tuples lacking an explicit `Z`/`ZM` modifier in plain WKT
 * so SpatiaLite's `GeomFromText` can parse them.
 */
export function normalizeWktImplicit3d(rawWkt: string): string {
  WKT_IMPLICIT_3D_RE.lastIndex = 0;
  let normalized = rawWkt.replace(
    WKT_IMPLICIT_3D_RE,
    (
      _full: string,
      geomType: string,
      coordPart: string,
      fourthCoord: string | undefined,
    ) => {
      const dimMod = fourthCoord !== undefined ? " ZM" : " Z";
      return `${geomType}${dimMod}${coordPart}`;
    },
  );
  if (/\bGEOMETRYCOLLECTION\s*\(/i.test(normalized)) {
    if (
      /\b(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)\s*ZM\s*\(/i.test(
        normalized,
      )
    ) {
      normalized = normalized.replace(
        /\b(GEOMETRYCOLLECTION)\s*\(/gi,
        "$1 ZM(",
      );
    } else if (
      /\b(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)\s*Z\s*\(/i.test(
        normalized,
      )
    ) {
      normalized = normalized.replace(
        /\b(GEOMETRYCOLLECTION)\s*\(/gi,
        "$1 Z(",
      );
    } else if (
      /\b(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)\s*M\s*\(/i.test(
        normalized,
      )
    ) {
      normalized = normalized.replace(
        /\b(GEOMETRYCOLLECTION)\s*\(/gi,
        "$1 M(",
      );
    }
  }
  return normalized;
}

/**
 * Parse and validate WKT or EWKT string before passing to SpatiaLite.
 */
export function parseWktGeometry(rawWkt: string):
  | { ok: true; wkt: string; isEWKT: boolean }
  | { ok: false; error: string } {
  const trimmedRaw = rawWkt.trim();
  const trimmedData = trimmedRaw.toUpperCase();

  if (/^SRID\b/i.test(trimmedRaw) || trimmedData.startsWith("SRID=")) {
    const ewktMatch = /^SRID\s*=\s*(-?\d+)\s*;\s*([\s\S]+)$/i.exec(trimmedRaw);
    if (!ewktMatch) {
      const preview =
        rawWkt.length > 50 ? rawWkt.substring(0, 50) + "..." : rawWkt;
      return {
        ok: false,
        error: `Invalid WKT geometry: '${preview}' could not be parsed`,
      };
    }
    const embeddedSrid = Number(ewktMatch[1]);
    const wktBody = (ewktMatch[2] ?? "").trim();
    const bodyUpper = wktBody.toUpperCase();
    if (
      !Number.isInteger(embeddedSrid) ||
      embeddedSrid < -1 ||
      embeddedSrid > 9999999 ||
      !VALID_WKT_TYPES.some((t) => bodyUpper.startsWith(t))
    ) {
      return {
        ok: false,
        error: "Invalid WKT geometry: missing valid geometry type",
      };
    }
    const normalizedBody = normalizeEwktDimensions(wktBody);
    return {
      ok: true,
      wkt: `SRID=${String(embeddedSrid)};${normalizedBody}`,
      isEWKT: true,
    };
  }

  if (!VALID_WKT_TYPES.some((t) => trimmedData.startsWith(t))) {
    return {
      ok: false,
      error: "Invalid WKT geometry: missing valid geometry type",
    };
  }

  return {
    ok: true,
    wkt: normalizeWktImplicit3d(rawWkt),
    isEWKT: false,
  };
}

function normalizeBufferDescriptor(
  finalValue: object,
  key: string,
): { success: true; value: Buffer } | { success: false; error: string } {
  if (!("data" in finalValue)) {
    return {
      success: false,
      error: `Invalid buffer data format for column: '${key}': missing data`,
    };
  }
  if (Array.isArray(finalValue.data)) {
    const validBytes = finalValue.data.every(
      (n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255,
    );
    if (!validBytes) {
      return {
        success: false,
        error: `Invalid buffer data format for column: '${key}': data array must contain only bytes (0-255)`,
      };
    }
    return { success: true, value: Buffer.from(finalValue.data) };
  }
  if (typeof finalValue.data === "string") {
    const cleanBase64 = finalValue.data.replace(/\s+/g, "");
    const isBase64 =
      /^[A-Za-z0-9+/_-]*={0,2}$/.test(cleanBase64) &&
      (cleanBase64.length % 4 === 0 ||
        cleanBase64.length % 4 === 2 ||
        cleanBase64.length % 4 === 3);
    if (!isBase64) {
      return {
        success: false,
        error: `Invalid buffer data format for column: '${key}': invalid base64`,
      };
    }
    return { success: true, value: Buffer.from(cleanBase64, "base64") };
  }
  return {
    success: false,
    error: `Invalid buffer data format for column: '${key}'`,
  };
}

function normalizeObjectColumnValue(
  finalValue: object,
  key: string,
): { success: true; value: unknown } | { success: false; error: string } {
  if (Buffer.isBuffer(finalValue)) {
    return { success: true, value: finalValue };
  }
  if (isArrayBuffer(finalValue)) {
    return { success: true, value: Buffer.from(finalValue) };
  }
  if (ArrayBuffer.isView(finalValue)) {
    return {
      success: true,
      value: Buffer.from(
        finalValue.buffer,
        finalValue.byteOffset,
        finalValue.byteLength,
      ),
    };
  }
  if (Object.prototype.toString.call(finalValue) === "[object Uint8Array]") {
    const arr: unknown = finalValue;
    if (ArrayBuffer.isView(arr)) {
      return {
        success: true,
        value: Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength),
      };
    }
    return { success: true, value: finalValue };
  }
  if ("type" in finalValue && finalValue.type === "Buffer") {
    return normalizeBufferDescriptor(finalValue, key);
  }
  if (
    finalValue instanceof Date ||
    Object.prototype.toString.call(finalValue) === "[object Date]"
  ) {
    const timeValue =
      finalValue instanceof Date
        ? finalValue.getTime()
        : Date.prototype.getTime.call(finalValue);
    if (isNaN(timeValue)) {
      return {
        success: false,
        error: `Invalid date value for column: '${key}'`,
      };
    }
    return {
      success: true,
      value:
        finalValue instanceof Date
          ? finalValue.toISOString()
          : Date.prototype.toISOString.call(finalValue),
    };
  }
  try {
    const jsonVal = JSON.stringify(finalValue, (_k, v: unknown) => {
      if (typeof v === "bigint") {
        if (v < MIN_SQLITE_INT64 || v > MAX_SQLITE_INT64) {
          throw new Error("BigInt exceeds 64-bit signed integer range");
        }
        return v.toString();
      }
      if (typeof v === "number" && Object.is(v, -0)) {
        return 0;
      }
      return v;
    });
    return { success: true, value: jsonVal };
  } catch (e) {
    return {
      success: false,
      error: `Invalid JSON for column '${key}': ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

function normalizeAdditionalColumnValue(
  value: unknown,
  key: string,
): { success: true; value: unknown } | { success: false; error: string } {
  let finalValue = value === undefined ? null : value;
  if (typeof finalValue === "number") {
    if (!Number.isFinite(finalValue)) {
      return {
        success: false,
        error: `Invalid numeric value for column '${key}': must be a finite number`,
      };
    }
    if (Object.is(finalValue, -0)) {
      finalValue = 0;
    }
    return { success: true, value: finalValue };
  }
  if (
    typeof finalValue === "bigint" &&
    (finalValue < MIN_SQLITE_INT64 || finalValue > MAX_SQLITE_INT64)
  ) {
    return {
      success: false,
      error: `Invalid numeric value for column '${key}': BigInt exceeds 64-bit signed integer range`,
    };
  }
  if (finalValue !== null && typeof finalValue === "object") {
    return normalizeObjectColumnValue(finalValue, key);
  }
  return { success: true, value: finalValue };
}

/**
 * Process and validate `additionalData` columns and values for parameterized INSERT.
 */
export function processAdditionalData(
  additionalData: Record<string, unknown>,
  geometryColumn: string,
  tableName: string,
  columns: string[],
  placeholders: string[],
  insertParams: unknown[],
  rawTableQualifier?: string,
): { success: true } | { success: false; error: string } {
  const seenColumns = new Set<string>();
  for (const [key, value] of Object.entries(additionalData)) {
    let colInfo: { sqlIdent: string; colName: string };
    try {
      colInfo = resolveSpatialColumn(key, tableName, rawTableQualifier);
    } catch (e) {
      return {
        success: false,
        error: e instanceof Error ? e.message : "Invalid column name",
      };
    }
    const lowerCol = colInfo.colName.toLowerCase();
    if (lowerCol === "_version") {
      return {
        success: false,
        error:
          "Cannot manually set _version column in additionalData. It is managed automatically by OCC triggers.",
      };
    }
    if (lowerCol === geometryColumn.toLowerCase()) {
      return {
        success: false,
        error: `Additional data cannot contain the geometry column '${key}'.`,
      };
    }
    if (seenColumns.has(lowerCol)) {
      return {
        success: false,
        error: `Duplicate column '${colInfo.colName}' in additional data.`,
      };
    }
    seenColumns.add(lowerCol);
    columns.push(colInfo.sqlIdent);
    placeholders.push("?");
    const normalized = normalizeAdditionalColumnValue(value, key);
    if (!normalized.success) {
      return normalized;
    }
    insertParams.push(normalized.value);
  }
  return { success: true };
}
