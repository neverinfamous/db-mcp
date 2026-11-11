/**
 * SpatiaLite Zod Schemas
 *
 * Input validation schemas for all SpatiaLite tool parameters.
 */

import { z } from "zod";
import {
  AdditionalColumnItemSchema,
  coerceAdditionalColumns,
  coerceBindParams,
  coerceBoolean,
  coerceGeometryData,
  coerceNumber,
  coerceOptionalString,
  coerceSingleString,
  VALID_ANALYSIS_TYPES,
  VALID_COLUMN_TYPES,
  VALID_FORMATS,
  VALID_GEOMETRY_TYPES,
  VALID_INDEX_ACTIONS,
  VALID_OPERATIONS,
} from "./schema-coercers.js";

// Required enum constants exported for handler-level validation.
// Required enums can't use z.preprocess coercion because the SDK's .partial()
// wraps the preprocess in .optional(), but the inner z.enum() still rejects
// undefined — producing raw MCP -32602 errors. Instead, use z.string() in
// the schema and validate in the handler's try/catch.
export {
  VALID_GEOMETRY_TYPES,
  VALID_ANALYSIS_TYPES,
  VALID_INDEX_ACTIONS,
  VALID_FORMATS,
  VALID_OPERATIONS,
  VALID_COLUMN_TYPES,
};

export const LoadSpatialiteSchema = z.object({
  forceReload: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe("Force reload if already loaded"),
  ),
});

export const CreateSpatialTableSchema = z.object({
  tableName: z.string().describe("Name of the spatial table to create"),
  geometryColumn: z.preprocess(
    coerceSingleString,
    z
      .string()
      .optional()
      .default("geom")
      .describe("Name of the geometry column"),
  ),
  geometryType: z.preprocess(
    coerceSingleString,
    z
      .string()
      .optional()
      .default("POINT")
      .describe(
        "Type of geometry to store (e.g., POINT, LINESTRING, POLYGON, MULTIPOINT, MULTILINESTRING, MULTIPOLYGON, GEOMETRY)",
      ),
  ),
  srid: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(-1)
      .max(9999999)
      .optional()
      .default(4326)
      .describe("Spatial Reference System ID (4326 for WGS84)"),
  ),
  dimension: z.preprocess(
    coerceSingleString,
    z
      .string()
      .optional()
      .default("XY")
      .describe("Coordinate dimension (XY, XYZ, XYM, XYZM, 2D, 3D)"),
  ),
  additionalColumns: z.preprocess(
    coerceAdditionalColumns,
    z
      .array(AdditionalColumnItemSchema)
      .optional()
      .default([])
      .describe("Additional non-spatial columns"),
  ),
});

export const SpatialQuerySchema = z.object({
  query: z.string().describe("Spatial SQL query using SpatiaLite functions"),
  params: z.preprocess(
    coerceBindParams,
    z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Query parameters (array or object)"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(100)
      .describe("Maximum rows to return"),
  ),
});

export const SpatialAnalysisSchema = z.object({
  analysisType: z
    .string()
    .describe(
      "Type of spatial analysis: nearest_neighbor, point_in_polygon, distance_matrix, spatial_extent",
    ),
  sourceTable: z.string().describe("Source table for analysis"),
  targetTable: z.preprocess(
    coerceOptionalString,
    z
      .string()
      .optional()
      .describe(
        "Target table for operations. For point_in_polygon, this should contain POLYGON geometries while sourceTable contains POINTs",
      ),
  ),
  geometryColumn: z.preprocess(
    coerceOptionalString,
    z
      .string()
      .optional()
      .default("geom")
      .describe("Geometry column name for source table"),
  ),
  targetGeometryColumn: z.preprocess(
    coerceOptionalString,
    z
      .string()
      .optional()
      .describe("Geometry column name for target table (defaults to geometryColumn)"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().nonnegative().optional().default(100).describe("Limit results"),
  ),
  excludeSelf: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "For nearest_neighbor and distance_matrix: exclude self-matches when source and target tables are the same (default: true)",
      ),
  ),
  includeGeometry: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Include full WKT geometry in results (default: false to reduce payload size)",
      ),
  ),
});

export const SpatialIndexSchema = z
  .object({
    tableName: z.string().describe("Name of the spatial table"),
    geometryColumn: z.preprocess(
      coerceOptionalString,
      z
        .string()
        .optional()
        .meta({ default: "geom" })
        .describe("Geometry column name"),
    ),
    action: z.preprocess(
      coerceOptionalString,
      z
        .string()
        .optional()
        .meta({ default: "create" })
        .describe("Action to perform: create, drop, check"),
    ),
  })
  .loose();

// [INVARIANT]: Keep top-level schema as z.object(...) so McpServer.normalizeObjectSchema()
// emits full JSON Schema properties in tools/list, and use .meta({ default }) instead of
// .default() so SDK validateToolInput() does not overwrite omitted distance/srid before handler runs.
export const GeometryTransformSchema = z
  .object({
    operation: z
      .string()
      .describe(
        "Geometry operation: buffer, intersection, union, difference, centroid, envelope, simplify",
      ),
    geometry1: z.preprocess(
      coerceGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .describe("First geometry (WKT, EWKT, or GeoJSON)"),
    ),
    geometry2: z.preprocess(
      (val: unknown): unknown => {
        if (val === null) return undefined;
        if (
          val instanceof Set ||
          Object.prototype.toString.call(val) === "[object Set]"
        ) {
          const arr = Array.from(val as Iterable<unknown>);
          if (arr.length === 0) return undefined;
        }
        if (Array.isArray(val) && val.length === 0) return undefined;
        const coerced = coerceGeometryData(val);
        if (typeof coerced === "string" && coerced.trim() === "") {
          return undefined;
        }
        return coerced;
      },
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .optional()
        .describe(
          "Second geometry for binary operations (intersection, union, difference)",
        ),
    ),
    distance: z.preprocess(
      coerceNumber,
      z
        .number()
        .optional()
        .meta({ default: 0.001 })
        .describe("Distance for buffer or simplify tolerance"),
    ),
    srid: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(-1)
        .max(9999999)
        .optional()
        .meta({ default: 4326 })
        .describe("SRID for geometry (default: 4326)"),
    ),
    simplifyTolerance: z.preprocess(
      coerceNumber,
      z
        .number()
        .optional()
        .describe(
          "For buffer or simplify operations: ST_Simplify tolerance to reduce vertices (0 disables buffer auto-simplification)",
        ),
    ),
  })
  .loose();

const coerceAdditionalData = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 0) return undefined;
    if (arr.length === 1) return coerceAdditionalData(arr[0]);
    return val;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceAdditionalData(val[0]);
    return val;
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    const rec: Record<string, unknown> = {};
    for (const [k, v] of (val as Map<unknown, unknown>).entries()) {
      rec[typeof k === "string" ? k : String(k)] = v;
    }
    return rec;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || /^(['"`])\s*\1$/.test(trimmed)) {
      return undefined;
    }
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(
          trimmed,
          (
            _key: string,
            v: unknown,
            context?: { source?: string },
          ): unknown => {
            if (
              typeof v === "number" &&
              !Number.isSafeInteger(v) &&
              typeof context?.source === "string" &&
              /^-?\d+$/.test(context.source)
            ) {
              return BigInt(context.source);
            }
            return v;
          },
        );
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string
      }
    }
  }
  return val;
};

const unwrapSingleDataItem = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1) return unwrapSingleDataItem(arr[0]);
    return val;
  }
  if (Array.isArray(val) && val.length === 1) {
    return unwrapSingleDataItem(val[0]);
  }
  return val;
};

const PlainGeoJsonObjectSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (val) =>
      Object.prototype.toString.call(val) === "[object Object]" &&
      !Buffer.isBuffer(val) &&
      !ArrayBuffer.isView(val),
    { error: "Expected WKT/GeoJSON string or plain GeoJSON object" },
  );

export const SpatialImportSchema = z
  .object({
    tableName: z.preprocess(
      coerceSingleString,
      z.string().describe("Target table name"),
    ),
    format: z.preprocess(
      coerceSingleString,
      z.string().describe("Input format: wkt or geojson"),
    ),
    data: z.preprocess(
      unwrapSingleDataItem,
      z
        .union([z.string(), PlainGeoJsonObjectSchema])
        .describe(
          "Geometry data (WKT string, GeoJSON string, or GeoJSON object)",
        ),
    ),
    geometryColumn: z.preprocess(
      coerceOptionalString,
      z
        .string()
        .optional()
        .meta({ default: "geom" })
        .describe("Name of the geometry column to insert into"),
    ),
    srid: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(-1)
        .max(9999999)
        .optional()
        .meta({ default: 4326 })
        .describe("SRID of input data"),
    ),
    additionalData: z.preprocess(
      coerceAdditionalData,
      z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Additional column values"),
    ),
  })
  .loose();
