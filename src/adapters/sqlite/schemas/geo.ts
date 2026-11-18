import { z } from "zod";
import { RowRecordSchema } from "./common.js";
import {
  DirectOptionalSchemaField,
  directConvenienceFilterFields,
} from "./core/count-exists.js";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { splitQuotedCommaColumns } from "./geo-coercion-helpers.js";
import {
  directGeoDistanceFields,
  directGeoLimitFields,
  directGeoNearbyCenterAndRadiusFields,
  directGeoNearbyTableAndCoordFields,
  directGeoReturnColumnsFields,
} from "./geo-direct-fields.js";
import {
  preprocessGeoDistanceDirectInput,
  preprocessGeoNearbyDirectInput,
} from "./geo-distance-nearby-direct-preprocess.js";
import {
  GEO_DISTANCE_ALIAS_MAP,
  preprocessGeoDistanceInput,
} from "./geo-distance-preprocess.js";
import { preprocessGeoNearbyInput } from "./geo-nearby-preprocess.js";
import {
  geoBoundsFields,
  geoClusterSpecificFields,
  geoLimitFields,
  geoReturnColumnsFields,
  geoTableAndCoordFields,
} from "./geo-table-fields.js";
import { convenienceFilterFields } from "./core/convenience.js";
import {
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterInput,
} from "./geo-table-preprocess.js";
import { OptionalWhereConditionsSchema } from "./where.js";

export {
  GEO_DISTANCE_ALIAS_MAP,
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterInput,
  preprocessGeoDistanceDirectInput,
  preprocessGeoDistanceInput,
  preprocessGeoNearbyDirectInput,
  preprocessGeoNearbyInput,
  splitQuotedCommaColumns,
};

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

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, .refine(), or field-level .default(...) so
// tools/list preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_geo_distance`. */
export const GeoDistanceSchema = z
  .object({
    ...directGeoDistanceFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_distance`. */
export const GeoDistanceDirectPostPreprocessSchema = z
  .object({
    lat1: z.number().min(-90).max(90).describe("Latitude of point 1"),
    lon1: z.number().min(-180).max(180).describe("Longitude of point 1"),
    lat2: z.number().min(-90).max(90).describe("Latitude of point 2"),
    lon2: z.number().min(-180).max(180).describe("Longitude of point 2"),
    unit: z
      .enum(["km", "miles", "meters"])
      .optional()
      .default("km")
      .describe("Unit of distance (km, miles, or meters)"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_geo_distance`. */
export const GeoDistanceValidationSchema = z.preprocess(
  preprocessGeoDistanceDirectInput,
  GeoDistanceDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_distance`. */
export const GeoDistancePostPreprocessSchema = z
  .object({
    lat1: z.number().min(-90).max(90).describe("Latitude of point 1"),
    lon1: z.number().min(-180).max(180).describe("Longitude of point 1"),
    lat2: z.number().min(-90).max(90).describe("Latitude of point 2"),
    lon2: z.number().min(-180).max(180).describe("Longitude of point 2"),
    unit: z
      .enum(["km", "miles", "meters"])
      .optional()
      .default("km")
      .describe("Unit of distance (km, miles, or meters)"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_geo_distance` with alias/container preprocessing. */
export const GeoDistanceCodeModeValidationSchema = z.preprocess(
  (val) => preprocessGeoDistanceInput(val, true),
  GeoDistancePostPreprocessSchema,
);

/** Validated `sqlite_geo_distance` input shape. */
export type GeoDistanceInput = z.infer<typeof GeoDistancePostPreprocessSchema>;

/** MCP registration schema for `sqlite_geo_nearby`. */
export const GeoNearbySchema = z
  .object({
    ...directGeoNearbyTableAndCoordFields,
    ...directGeoNearbyCenterAndRadiusFields,
    ...directGeoLimitFields,
    ...directGeoReturnColumnsFields,
    ...directConvenienceFilterFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_nearby`. */
export const GeoNearbyDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    latColumn: z.string().describe("Latitude column"),
    lonColumn: z.string().describe("Longitude column"),
    centerLat: z.number().min(-90).max(90).describe("Center latitude"),
    centerLon: z.number().min(-180).max(180).describe("Center longitude"),
    radius: z.number().nonnegative().describe("Radius"),
    unit: z
      .enum(["km", "miles", "meters"])
      .optional()
      .default("km")
      .describe("Unit of distance (km, miles, or meters)"),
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
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_geo_nearby`. */
export const GeoNearbyValidationSchema = z.preprocess(
  preprocessGeoNearbyDirectInput,
  GeoNearbyDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_nearby`. */
export const GeoNearbyPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    latColumn: z.string().describe("Latitude column"),
    lonColumn: z.string().describe("Longitude column"),
    centerLat: z.number().min(-90).max(90).describe("Center latitude"),
    centerLon: z.number().min(-180).max(180).describe("Center longitude"),
    radius: z.number().nonnegative().describe("Radius"),
    unit: z
      .enum(["km", "miles", "meters"])
      .optional()
      .default("km")
      .describe("Unit of distance (km, miles, or meters)"),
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
  .strict();

/** Code Mode handler-side validation schema for `sqlite_geo_nearby` with alias/container preprocessing. */
export const GeoNearbyCodeModeValidationSchema = z.preprocess(
  (val) => preprocessGeoNearbyInput(val, true),
  GeoNearbyPostPreprocessSchema,
);

/** Validated `sqlite_geo_nearby` input shape. */
export type GeoNearbyInput = z.infer<typeof GeoNearbyPostPreprocessSchema>;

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
  (val) => preprocessGeoBoundingBoxInput(val, false),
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
  (val) => preprocessGeoClusterInput(val, false),
  GeoClusterPostPreprocessSchema,
);

/** Validated `sqlite_geo_cluster` input shape. */
export type GeoClusterInput = z.infer<typeof GeoClusterPostPreprocessSchema>;
