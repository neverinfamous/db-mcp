import { WhereConditionSchema } from "./where.js";
/**
 * Geospatial Tool Output Schemas (7 tools)
 */

import { z } from "zod";
import { RowRecordSchema } from "./common.js";
import { ErrorFieldsMixin } from "./error-mixin.js";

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

/**
 * Coerce string-typed numbers to actual numbers.
 */
const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

/**
 * Coerce empty string units to undefined, but keep invalid units so Zod can reject them
 */
const coerceUnit = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    return val.trim().toLowerCase();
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
  limit: z.preprocess(coerceNumber, z.number().int().nonnegative().optional().default(100).describe("Maximum number of results to return")),
  returnColumns: z.array(z.string()).optional().describe("Optional list of columns to return"),
});
export type GeoNearbyInput = z.infer<typeof GeoNearbySchema>;

export const GeoBoundingBoxSchema = z.object({
  table: z.string().describe("Table name"),
  latColumn: z.string().describe("Latitude column"),
  lonColumn: z.string().describe("Longitude column"),
  minLat: z.preprocess(coerceNumber, z.number().min(-90).max(90).describe("Minimum latitude (must be <= maxLat)")),
  maxLat: z.preprocess(coerceNumber, z.number().min(-90).max(90).describe("Maximum latitude (must be >= minLat)")),
  minLon: z.preprocess(coerceNumber, z.number().min(-180).max(180).describe("Minimum longitude (can be > maxLon to cross antimeridian)")),
  maxLon: z.preprocess(coerceNumber, z.number().min(-180).max(180).describe("Maximum longitude")),
  limit: z.preprocess(coerceNumber, z.number().int().nonnegative().optional().default(100).describe("Maximum number of results to return")),
  returnColumns: z.array(z.string()).optional().describe("Optional list of columns to return"),
}).refine(data => data.minLat <= data.maxLat, {
  message: "minLat must be less than or equal to maxLat",
  path: ["minLat"],
});
export type GeoBoundingBoxInput = z.infer<typeof GeoBoundingBoxSchema>;

export const GeoClusterSchema = z.object({
  table: z.string().describe("Table name"),
  latColumn: z.string().describe("Latitude column"),
  lonColumn: z.string().describe("Longitude column"),
  gridSize: z.preprocess(
    coerceNumber,
    z.number().positive().max(360).optional().default(0.1).describe("Grid size in degrees"),
  ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(coerceNumber, z.number().int().nonnegative().optional().default(100).describe("Maximum number of results to return")),
});
export type GeoClusterInput = z.infer<typeof GeoClusterSchema>;
