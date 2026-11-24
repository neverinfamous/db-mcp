/**
 * SpatiaLite GeoJSON Import Helpers
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveSpatialColumn } from "./identifiers.js";

const FORBIDDEN_GEOJSON_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function hasForbiddenJsonKeys(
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
    Object.getOwnPropertyNames(val).some((k) => FORBIDDEN_GEOJSON_KEYS.has(k))
  ) {
    return true;
  }
  seen.add(val);
  if (Array.isArray(val)) {
    const dirty = val.some((item) => hasForbiddenJsonKeys(item, seen));
    seen.delete(val);
    return dirty;
  }
  const dirty = Object.values(val).some((child) =>
    hasForbiddenJsonKeys(child, seen),
  );
  seen.delete(val);
  return dirty;
}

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

function normalizeGeoJsonCoordinates(coords: unknown): unknown {
  if (Array.isArray(coords)) {
    return coords.map((item) => normalizeGeoJsonCoordinates(item));
  }
  if (typeof coords === "bigint") {
    return Number(coords);
  }
  if (typeof coords === "number") {
    return Object.is(coords, -0) ? 0 : coords;
  }
  if (typeof coords === "string") {
    const trimmed = coords.trim();
    if (
      trimmed !== "" &&
      /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(trimmed)
    ) {
      const num = Number(trimmed);
      if (Number.isFinite(num)) {
        return Object.is(num, -0) ? 0 : num;
      }
    }
  }
  return coords;
}

const MULTI_TO_SINGLE_GEOM: Record<string, string> = {
  MultiPoint: "Point",
  MultiLineString: "LineString",
  MultiPolygon: "Polygon",
};

function isNestedCoordArray(val: unknown): val is unknown[] {
  return (
    Array.isArray(val) &&
    val.length > 0 &&
    val.every((c) => Array.isArray(c))
  );
}

function appendFlattenedGeometryChild(
  flattened: Record<string, unknown>[],
  rawGeom: unknown,
  coerceCoords: boolean,
): void {
  if (!isRecord(rawGeom)) {
    throw new Error("Invalid geometry in GeometryCollection");
  }
  const child = sanitizeGeoJsonGeometry(rawGeom, coerceCoords);
  const childType = child["type"];
  const coords = child["coordinates"];
  if (
    childType === "GeometryCollection" &&
    Array.isArray(child["geometries"])
  ) {
    for (const sub of child["geometries"]) {
      if (isRecord(sub)) {
        flattened.push(sub);
      }
    }
    return;
  }
  const singleType =
    typeof childType === "string"
      ? MULTI_TO_SINGLE_GEOM[childType]
      : undefined;
  if (singleType !== undefined && isNestedCoordArray(coords)) {
    for (const itemCoords of coords) {
      flattened.push({ type: singleType, coordinates: itemCoords });
    }
    return;
  }
  flattened.push(child);
}

export function sanitizeGeoJsonGeometry(
  geom: Record<string, unknown>,
  coerceCoords: boolean,
): Record<string, unknown> {
  const rawTypeVal = geom["type"];
  const typeVal =
    typeof rawTypeVal === "string"
      ? VALID_GEOJSON_GEOMETRY_TYPES.find(
          (t) => t.toLowerCase() === rawTypeVal.trim().toLowerCase(),
        )
      : undefined;
  if (typeVal === undefined) {
    throw new Error("Invalid or missing GeoJSON type");
  }
  if (typeVal === "GeometryCollection") {
    const geoms = geom["geometries"];
    if (!Array.isArray(geoms)) {
      throw new Error("Missing or invalid geometries array");
    }
    const flattened: Record<string, unknown>[] = [];
    for (const g of geoms) {
      appendFlattenedGeometryChild(flattened, g, coerceCoords);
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
    coordinates: coerceCoords
      ? normalizeGeoJsonCoordinates(geom["coordinates"])
      : geom["coordinates"],
  };
}

function parseRawGeoJsonObject(
  rawJson: string | Record<string, unknown>,
): Record<string, unknown> {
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
  if (typeof rawJson === "string" && hasForbiddenJsonKeys(parsed)) {
    throw new ValidationError(
      "Invalid GeoJSON: Unsafe property key detected",
      "VALIDATION_ERROR",
    );
  }
  return isRecord(parsed) ? parsed : {};
}

function extractGeoJsonFeatureItem(
  featureObj: Record<string, unknown>,
  baseAdditionalData: Record<string, unknown> | undefined,
  pragmaTable: string,
  rawTableQualifier: string | undefined,
  stringifyCleanGeom: (geom: Record<string, unknown>) => string,
): GeoJsonFeatureToImport {
  const geometry = featureObj["geometry"];
  if (geometry === undefined) {
    throw new Error("Feature missing geometry member");
  }
  if (geometry !== null && !isRecord(geometry)) {
    throw new Error("Feature geometry must be an object or null");
  }
  const featProps = featureObj["properties"];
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
  return {
    geomStr: geometry === null ? "null" : stringifyCleanGeom(geometry),
    additionalData: featAdditionalData,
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
  coerceCoords = true,
): GeoJsonFeatureToImport[] {
  const stringifyCleanGeom = (geom: Record<string, unknown>): string =>
    JSON.stringify(sanitizeGeoJsonGeometry(geom, coerceCoords), (_k, v: unknown) =>
      typeof v === "bigint" ? Number(v) : v,
    );
  const obj = parseRawGeoJsonObject(rawJson);

  if (obj["type"] === "FeatureCollection") {
    const features = obj["features"];
    if (!Array.isArray(features)) {
      throw new Error("FeatureCollection missing features array");
    }
    return features.map((f: unknown) => {
      if (!isRecord(f) || f["type"] !== "Feature") {
        throw new Error("Invalid feature in FeatureCollection");
      }
      return extractGeoJsonFeatureItem(
        f,
        baseAdditionalData,
        pragmaTable,
        rawTableQualifier,
        stringifyCleanGeom,
      );
    });
  }
  if (obj["type"] === "Feature") {
    return [
      extractGeoJsonFeatureItem(
        obj,
        baseAdditionalData,
        pragmaTable,
        rawTableQualifier,
        stringifyCleanGeom,
      ),
    ];
  }
  return [
    {
      geomStr: stringifyCleanGeom(obj),
      additionalData: baseAdditionalData ?? {},
    },
  ];
}
