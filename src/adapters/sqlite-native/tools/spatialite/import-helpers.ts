/**
 * SpatiaLite Import Validation & Data Processing Helpers
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { resolveSpatialColumn } from "./identifiers.js";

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

export const VALID_GEOJSON_GEOMETRY_TYPES = [
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
] as const;

export interface GeoJsonFeatureToImport {
  geomStr: string;
  additionalData: Record<string, unknown>;
}

/**
 * Merge base `additionalData` with GeoJSON Feature `properties`, deduplicating
 * keys case-insensitively (and across table-qualified column aliases).
 */
export function mergeAdditionalData(
  baseData: Record<string, unknown> | undefined,
  overrideProps: Record<string, unknown>,
  tableName: string,
  rawTableQualifier?: string,
): Record<string, unknown> {
  if (!baseData || Object.keys(baseData).length === 0) {
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(overrideProps)) {
      Object.defineProperty(copy, k, {
        value: v,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return copy;
  }
  const byNormLower = new Map<string, { key: string; value: unknown }>();
  for (const [k, v] of Object.entries(baseData)) {
    let normLower = k.toLowerCase();
    try {
      normLower = resolveSpatialColumn(
        k,
        tableName,
        rawTableQualifier,
      ).colName.toLowerCase();
    } catch {
      // Let processAdditionalData report invalid column names
    }
    byNormLower.set(normLower, { key: k, value: v });
  }
  for (const [k, v] of Object.entries(overrideProps)) {
    let normLower = k.toLowerCase();
    try {
      normLower = resolveSpatialColumn(
        k,
        tableName,
        rawTableQualifier,
      ).colName.toLowerCase();
    } catch {
      // Let processAdditionalData report invalid column names
    }
    byNormLower.set(normLower, { key: k, value: v });
  }
  const merged: Record<string, unknown> = {};
  for (const entry of byNormLower.values()) {
    Object.defineProperty(merged, entry.key, {
      value: entry.value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return merged;
}

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

/**
 * Validate and sanitize a GeoJSON Geometry object, stripping RFC 7946 §6.1
 * foreign members (e.g. `id`, `title`, custom metadata) that SpatiaLite's
 * `GeomFromGeoJSON` C parser would otherwise reject.
 */
export function sanitizeGeoJsonGeometry(
  geom: Record<string, unknown>,
): Record<string, unknown> {
  const typeVal = geom["type"];
  if (
    typeof typeVal !== "string" ||
    !VALID_GEOJSON_GEOMETRY_TYPES.some((t) => t === typeVal)
  ) {
    throw new Error("Invalid or missing GeoJSON type");
  }
  if (typeVal === "GeometryCollection") {
    const geoms = geom["geometries"];
    if (!Array.isArray(geoms)) {
      throw new Error("Missing or invalid geometries array");
    }
    const flattened: Record<string, unknown>[] = [];
    for (const g of geoms) {
      if (!isRecord(g)) {
        throw new Error("Invalid geometry in GeometryCollection");
      }
      const child = sanitizeGeoJsonGeometry(g);
      const childType = child["type"];
      const coords = child["coordinates"];
      if (
        childType === "GeometryCollection" &&
        Array.isArray(child["geometries"])
      ) {
        for (const sub of child["geometries"] as Record<string, unknown>[]) {
          flattened.push(sub);
        }
      } else if (
        childType === "MultiPoint" &&
        Array.isArray(coords) &&
        coords.length > 0 &&
        coords.every((c) => Array.isArray(c))
      ) {
        for (const ptCoords of coords as unknown[]) {
          flattened.push({ type: "Point", coordinates: ptCoords });
        }
      } else if (
        childType === "MultiLineString" &&
        Array.isArray(coords) &&
        coords.length > 0 &&
        coords.every((c) => Array.isArray(c))
      ) {
        for (const lineCoords of coords as unknown[]) {
          flattened.push({ type: "LineString", coordinates: lineCoords });
        }
      } else if (
        childType === "MultiPolygon" &&
        Array.isArray(coords) &&
        coords.length > 0 &&
        coords.every((c) => Array.isArray(c))
      ) {
        for (const polyCoords of coords as unknown[]) {
          flattened.push({ type: "Polygon", coordinates: polyCoords });
        }
      } else {
        flattened.push(child);
      }
    }
    return {
      type: "GeometryCollection",
      geometries: flattened,
    };
  }
  if (!Array.isArray(geom["coordinates"])) {
    throw new Error("Missing or invalid coordinates array");
  }
  return {
    type: typeVal,
    coordinates: geom["coordinates"],
  };
}

/**
 * Parse and validate GeoJSON string into an array of features to import.
 */
export function parseGeoJsonFeatures(
  rawJson: string | Record<string, unknown>,
  baseAdditionalData: Record<string, unknown> | undefined,
  pragmaTable: string,
  rawTableQualifier?: string,
): GeoJsonFeatureToImport[] {
  const stringifyCleanGeom = (geom: Record<string, unknown>): string =>
    JSON.stringify(sanitizeGeoJsonGeometry(geom), (_k, v: unknown) =>
      typeof v === "bigint" ? Number(v) : v,
    );
  const parsed: unknown =
    typeof rawJson === "string"
      ? JSON.parse(
          rawJson,
          (
            _key: string,
            val: unknown,
            context?: { source?: string },
          ): unknown => {
            if (
              typeof val === "number" &&
              !Number.isSafeInteger(val) &&
              typeof context?.source === "string" &&
              /^-?\d+$/.test(context.source)
            ) {
              return BigInt(context.source);
            }
            return val;
          },
        )
      : rawJson;
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("Must be a JSON object");
  }

  // Arrays fall through to the "Invalid or missing GeoJSON type" error below
  const obj: Record<string, unknown> = isRecord(parsed) ? parsed : {};
  const featuresToImport: GeoJsonFeatureToImport[] = [];

  if (obj["type"] === "FeatureCollection") {
    const features = obj["features"];
    if (!Array.isArray(features)) {
      throw new Error("FeatureCollection missing features array");
    }
    for (const f of features) {
      if (!isRecord(f) || f["type"] !== "Feature") {
        throw new Error("Invalid feature in FeatureCollection");
      }
      const geometry = f["geometry"];
      if (geometry === undefined) {
        throw new Error("Feature missing geometry member");
      }
      if (geometry !== null && !isRecord(geometry)) {
        throw new Error("Feature geometry must be an object or null");
      }
      const featProps = f["properties"];
      if (
        featProps !== undefined &&
        featProps !== null &&
        !isRecord(featProps)
      ) {
        throw new Error("Feature properties must be an object or null");
      }
      const featAdditionalData = isRecord(featProps)
        ? mergeAdditionalData(
            baseAdditionalData,
            featProps,
            pragmaTable,
            rawTableQualifier,
          )
        : { ...(baseAdditionalData ?? {}) };
      featuresToImport.push({
        geomStr:
          geometry === null ? "null" : stringifyCleanGeom(geometry),
        additionalData: featAdditionalData,
      });
    }
  } else if (obj["type"] === "Feature") {
    if (obj["geometry"] === undefined) {
      throw new Error("Feature missing geometry member");
    }
    if (obj["geometry"] !== null && !isRecord(obj["geometry"])) {
      throw new Error("Feature geometry must be an object or null");
    }
    const featProps = obj["properties"];
    if (featProps !== undefined && featProps !== null && !isRecord(featProps)) {
      throw new Error("Feature properties must be an object or null");
    }
    const featAdditionalData = isRecord(featProps)
      ? mergeAdditionalData(
          baseAdditionalData,
          featProps,
          pragmaTable,
          rawTableQualifier,
        )
      : { ...(baseAdditionalData ?? {}) };
    featuresToImport.push({
      geomStr:
        obj["geometry"] === null
          ? "null"
          : stringifyCleanGeom(obj["geometry"]),
      additionalData: featAdditionalData,
    });
  } else {
    featuresToImport.push({
      geomStr: stringifyCleanGeom(obj),
      additionalData: baseAdditionalData ?? {},
    });
  }

  return featuresToImport;
}

/**
 * Normalize ISO SQL/MM 3D/4D WKT dimension tokens (`POINT Z(...)`, `POINT ZM(...)`, `POINT M(...)`)
 * to PostGIS EWKT syntax expected by SpatiaLite's `GeomFromEWKT`.
 */
function normalizeEwktDimensions(wktBody: string): string {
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

/**
 * Normalize 3D/4D coordinate tuples lacking an explicit `Z`/`ZM` modifier in plain WKT
 * so SpatiaLite's `GeomFromText` can parse them.
 */
export function normalizeWktImplicit3d(rawWkt: string): string {
  const numRe = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?";
  let normalized = rawWkt.replace(
    new RegExp(
      `\\b(POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON)\\s*(\\(+\\s*${numRe}\\s+${numRe}\\s+${numRe}(?:\\s+(${numRe}))?\\s*[,)])`,
      "gi",
    ),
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
    let finalValue = value;
    if (finalValue === undefined) {
      finalValue = null;
    }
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
      if (Buffer.isBuffer(finalValue)) {
        // leave as is
      } else if (isArrayBuffer(finalValue)) {
        finalValue = Buffer.from(finalValue);
      } else if (ArrayBuffer.isView(finalValue)) {
        finalValue = Buffer.from(
          finalValue.buffer,
          finalValue.byteOffset,
          finalValue.byteLength,
        );
      } else if (
        Object.prototype.toString.call(finalValue) === "[object Uint8Array]"
      ) {
        // Fallback for strange realms
        const arr = finalValue as unknown;
        if (ArrayBuffer.isView(arr)) {
          finalValue = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
        }
      } else if (
        finalValue !== null &&
        typeof finalValue === "object" &&
        "type" in finalValue &&
        finalValue.type === "Buffer"
      ) {
        if (!("data" in finalValue)) {
          return {
            success: false,
            error: `Invalid buffer data format for column: '${key}': missing data`,
          };
        }
        if (Array.isArray(finalValue.data)) {
          if (
            !finalValue.data.every(
              (n) =>
                typeof n === "number" &&
                Number.isInteger(n) &&
                n >= 0 &&
                n <= 255,
            )
          ) {
            return {
              success: false,
              error: `Invalid buffer data format for column: '${key}': data array must contain only bytes (0-255)`,
            };
          }
          finalValue = Buffer.from(finalValue.data);
        } else if (typeof finalValue.data === "string") {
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
          finalValue = Buffer.from(cleanBase64, "base64");
        } else {
          return {
            success: false,
            error: `Invalid buffer data format for column: '${key}'`,
          };
        }
      } else if (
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
        finalValue =
          finalValue instanceof Date
            ? finalValue.toISOString()
            : Date.prototype.toISOString.call(finalValue);
      } else {
        try {
          finalValue = JSON.stringify(finalValue, (_k, v: unknown) => {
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
        } catch (e) {
          return {
            success: false,
            error: `Invalid JSON for column '${key}': ${e instanceof Error ? e.message : String(e)}`,
          };
        }
      }
    }
    insertParams.push(finalValue);
  }
  return { success: true };
}
