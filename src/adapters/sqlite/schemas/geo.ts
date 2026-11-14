import { OptionalWhereConditionsSchema } from "./where.js";
/**
 * Geospatial Tool Output and Input Schemas (7 tools)
 */

import { z } from "zod";
import { RowRecordSchema } from "./common.js";
import { convenienceFilterFields } from "./core/convenience.js";
import { ErrorFieldsMixin } from "./error-mixin.js";
import {
  coerceGeoReturnColumns,
  splitQuotedCommaColumns,
} from "./geo-coercion-helpers.js";
import {
  geoBoundsFields,
  geoClusterSpecificFields,
  geoLimitFields,
  geoReturnColumnsFields,
  geoTableAndCoordFields,
} from "./geo-table-fields.js";
import {
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterInput,
} from "./geo-table-preprocess.js";

export { splitQuotedCommaColumns };

/**
 * sqlite_geo_distance output
 */
export const GeoDistanceOutputSchema = z
  .object({
    success: z.boolean(),
    distance: z.number().optional(),
    unit: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_geo_bounding_box output
 */
export const GeoBoundingBoxOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Result item with distance for geo queries
 */
const GeoDistanceResultSchema = z
  .object({
    distance: z.number().optional(),
  })
  .loose();

/**
 * sqlite_geo_within_radius output
 */
export const GeoWithinRadiusOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(GeoDistanceResultSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_geo_cluster output
 */
export const GeoClusterOutputSchema = z
  .object({
    success: z.boolean(),
    clusters: z
      .array(
        z.object({
          clusterId: z.number(),
          center: z.object({
            latitude: z.number(),
            longitude: z.number(),
          }),
          pointCount: z.number(),
          points: z.array(RowRecordSchema).optional(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================

const unwrapSingleElement = (val: unknown): unknown => {
  if (Array.isArray(val) && val.length === 1) return val[0];
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1) return arr[0];
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(val instanceof Uint8Array) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val))
  ) {
    const arr = Array.from(val as unknown as ArrayLike<unknown>);
    if (arr.length === 1) return arr[0];
  }
  return val;
};

/**
 * Coerce string-typed numbers to actual numbers, rejecting hex/binary/octal literals.
 */
const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const coerceOptionalNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null || val === undefined) return undefined;
  return coerceNumber(val);
};

const coerceOptionalString = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  return val === null ? undefined : val;
};

const coerceOptionalConditions = (val: unknown): unknown =>
  val === null ? undefined : val;

const UNIT_ALIASES: Record<string, string> = {
  km: "km",
  kms: "km",
  kilometer: "km",
  kilometers: "km",
  kilometre: "km",
  kilometres: "km",
  miles: "miles",
  mile: "miles",
  mi: "miles",
  meters: "meters",
  meter: "meters",
  metre: "meters",
  metres: "meters",
  m: "meters",
};

/**
 * Coerce empty string or null units to undefined, normalize common unit aliases,
 * and keep invalid units so Zod can reject them.
 */
const coerceUnit = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null || val === undefined) return undefined;
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (trimmed === "") return undefined;
    return UNIT_ALIASES[trimmed] ?? trimmed;
  }
  return val;
};

export const GeoDistanceSchema = z.object({
  lat1: z.preprocess(
    coerceNumber,
    z.number().min(-90).max(90).describe("Latitude of point 1"),
  ),
  lon1: z.preprocess(
    coerceNumber,
    z.number().min(-180).max(180).describe("Longitude of point 1"),
  ),
  lat2: z.preprocess(
    coerceNumber,
    z.number().min(-90).max(90).describe("Latitude of point 2"),
  ),
  lon2: z.preprocess(
    coerceNumber,
    z.number().min(-180).max(180).describe("Longitude of point 2"),
  ),
  unit: z.preprocess(
    coerceUnit,
    z.enum(["km", "miles", "meters"]).optional().default("km").describe("Unit of distance (km, miles, or meters)"),
  ),
});
export type GeoDistanceInput = z.infer<typeof GeoDistanceSchema>;

export const GeoNearbySchema = z.object({
  table: z.string().describe("Table name"),
  latColumn: z.string().describe("Latitude column"),
  lonColumn: z.string().describe("Longitude column"),
  centerLat: z.preprocess(
    coerceNumber,
    z.number().min(-90).max(90).describe("Center latitude"),
  ),
  centerLon: z.preprocess(
    coerceNumber,
    z.number().min(-180).max(180).describe("Center longitude"),
  ),
  radius: z.preprocess(coerceNumber, z.number().nonnegative().describe("Radius")),
  unit: z.preprocess(
    coerceUnit,
    z.enum(["km", "miles", "meters"]).optional().default("km").describe("Unit of distance (km, miles, or meters)"),
  ),
  limit: z.preprocess(coerceOptionalNumber, z.number().int().nonnegative().optional().default(100).describe("Maximum number of results to return")),
  returnColumns: z
    .preprocess(coerceGeoReturnColumns, z.array(z.string()).optional())
    .describe("Optional list of columns to return"),
  conditions: z.preprocess(coerceOptionalConditions, OptionalWhereConditionsSchema).describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(coerceOptionalString, z.string().optional())
    .describe("Optional SQL WHERE clause"),
});
export type GeoNearbyInput = z.infer<typeof GeoNearbySchema>;

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, .refine(), or field-level .default(...) so
// tools/list preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxSchema = z
  .object({
    ...geoTableAndCoordFields,
    ...geoBoundsFields,
    ...geoLimitFields,
    ...geoReturnColumnsFields,
    ...convenienceFilterFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    latColumn: z.string().describe("Latitude column"),
    lonColumn: z.string().describe("Longitude column"),
    minLat: z
      .number()
      .min(-90)
      .max(90)
      .describe("Minimum latitude (must be <= maxLat)"),
    maxLat: z
      .number()
      .min(-90)
      .max(90)
      .describe("Maximum latitude (must be >= minLat)"),
    minLon: z
      .number()
      .min(-180)
      .max(180)
      .describe("Minimum longitude (can be > maxLon to cross antimeridian)"),
    maxLon: z.number().min(-180).max(180).describe("Maximum longitude"),
    limit: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(100)
      .describe("Maximum number of results to return"),
    returnColumns: z
      .array(z.string())
      .optional()
      .describe("Optional list of columns to return"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z.string().optional().describe("Optional SQL WHERE clause"),
  })
  .strict()
  .refine((data) => data.minLat <= data.maxLat, {
    message: "minLat must be less than or equal to maxLat",
    path: ["minLat"],
  });

/** Handler-side validation schema for `sqlite_geo_bounding_box` with alias/container preprocessing. */
export const GeoBoundingBoxValidationSchema = z.preprocess(
  preprocessGeoBoundingBoxInput,
  GeoBoundingBoxPostPreprocessSchema,
);

/** Validated `sqlite_geo_bounding_box` input shape. */
export type GeoBoundingBoxInput = z.infer<
  typeof GeoBoundingBoxPostPreprocessSchema
>;

/** MCP registration schema for `sqlite_geo_cluster`. */
export const GeoClusterSchema = z
  .object({
    ...geoTableAndCoordFields,
    ...geoClusterSpecificFields,
    ...convenienceFilterFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_geo_cluster`. */
export const GeoClusterPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    latColumn: z.string().describe("Latitude column"),
    lonColumn: z.string().describe("Longitude column"),
    gridSize: z
      .number()
      .positive()
      .max(360)
      .optional()
      .default(0.1)
      .describe("Grid size in degrees"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(100)
      .describe("Maximum number of results to return"),
  })
  .strict();

/** Handler-side validation schema for `sqlite_geo_cluster` with alias/container preprocessing. */
export const GeoClusterValidationSchema = z.preprocess(
  preprocessGeoClusterInput,
  GeoClusterPostPreprocessSchema,
);

/** Validated `sqlite_geo_cluster` input shape. */
export type GeoClusterInput = z.infer<typeof GeoClusterPostPreprocessSchema>;
