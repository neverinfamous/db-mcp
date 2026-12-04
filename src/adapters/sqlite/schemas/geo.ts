import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../utils/zod-helpers.js";
import { RowRecordSchema } from "./common.js";
import {
  DirectOptionalSchemaField,
  directConvenienceFilterFields,
} from "./core/count-exists.js";
import { ErrorFieldsMixin } from "./error-mixin.js";
import {
  INVALID_GEO_TABLE_INPUT,
  splitQuotedCommaColumns,
} from "./geo-coercion-helpers.js";
import {
  directGeoBoundsFields,
  directGeoClusterSpecificFields,
  directGeoDistanceFields,
  directGeoLimitFields,
  directGeoNearbyCenterAndRadiusFields,
  directGeoNearbyTableAndCoordFields,
  directGeoReturnColumnsFields,
  directGeoTableAndCoordFields,
} from "./geo-direct-fields.js";
import {
  preprocessGeoDistanceDirectInput,
  preprocessGeoNearbyDirectInput,
} from "./geo-distance-nearby-direct-preprocess.js";
import {
  preprocessGeoBoundingBoxDirectInput,
  preprocessGeoClusterDirectInput,
} from "./geo-regions-direct-preprocess.js";
import {
  GEO_DISTANCE_ALIAS_MAP,
  preprocessGeoDistanceInput,
} from "./geo-distance-preprocess.js";
import { preprocessGeoNearbyInput } from "./geo-nearby-preprocess.js";
import {
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterInput,
} from "./geo-table-preprocess.js";
import { OptionalWhereConditionsSchema } from "./where.js";

export {
  GEO_DISTANCE_ALIAS_MAP,
  preprocessGeoBoundingBoxDirectInput,
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterDirectInput,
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

const geoDistancePostFields = {
  lat1: z.number().min(-90).max(90).describe("Latitude of point 1"),
  lon1: z.number().min(-180).max(180).describe("Longitude of point 1"),
  lat2: z.number().min(-90).max(90).describe("Latitude of point 2"),
  lon2: z.number().min(-180).max(180).describe("Longitude of point 2"),
  unit: z
    .enum(["km", "miles", "meters"])
    .optional()
    .default("km")
    .describe("Unit of distance (km, miles, or meters)"),
};

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_distance`. */
export const GeoDistanceDirectPostPreprocessSchema = z
  .object(geoDistancePostFields)
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_geo_distance`. */
export const GeoDistanceValidationSchema = buildValidatedPreprocessSchema(
  preprocessGeoDistanceDirectInput,
  INVALID_GEO_TABLE_INPUT,
  GeoDistanceDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid geo_distance parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_distance`. */
export const GeoDistancePostPreprocessSchema = z
  .object(geoDistancePostFields)
  .strict();

/** Code Mode handler-side validation schema for `sqlite_geo_distance` with alias/container preprocessing. */
export const GeoDistanceCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessGeoDistanceInput(val, true),
    INVALID_GEO_TABLE_INPUT,
    GeoDistancePostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid geo_distance parameters",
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

const geoNearbyPostFields = {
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
    .max(1000)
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
};

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_nearby`. */
export const GeoNearbyDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    ...geoNearbyPostFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_geo_nearby`. */
export const GeoNearbyValidationSchema = buildValidatedPreprocessSchema(
  preprocessGeoNearbyDirectInput,
  INVALID_GEO_TABLE_INPUT,
  GeoNearbyDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid geo_nearby parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_nearby`. */
export const GeoNearbyPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    ...geoNearbyPostFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_geo_nearby` with alias/container preprocessing. */
export const GeoNearbyCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessGeoNearbyInput(val, true),
  INVALID_GEO_TABLE_INPUT,
  GeoNearbyPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid geo_nearby parameters",
);

/** Validated `sqlite_geo_nearby` input shape. */
export type GeoNearbyInput = z.infer<typeof GeoNearbyPostPreprocessSchema>;

/** MCP registration schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxSchema = z
  .object({
    ...directGeoTableAndCoordFields,
    ...directGeoBoundsFields,
    ...directGeoLimitFields,
    ...directGeoReturnColumnsFields,
    ...directConvenienceFilterFields,
  })
  .strict();

const geoBoundingBoxPostFields = {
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
    .max(1000)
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
};

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    ...geoBoundingBoxPostFields,
  })
  .strict()
  .refine((data) => data.minLat <= data.maxLat, {
    message: "minLat must be less than or equal to maxLat",
    path: ["minLat"],
  });

/** Direct MCP handler-side validation schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxValidationSchema = buildValidatedPreprocessSchema(
  preprocessGeoBoundingBoxDirectInput,
  INVALID_GEO_TABLE_INPUT,
  GeoBoundingBoxDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid geo_bounding_box parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_bounding_box`. */
export const GeoBoundingBoxPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    ...geoBoundingBoxPostFields,
  })
  .strict()
  .refine((data) => data.minLat <= data.maxLat, {
    message: "minLat must be less than or equal to maxLat",
    path: ["minLat"],
  });

/** Code Mode handler-side validation schema for `sqlite_geo_bounding_box` with alias/container preprocessing. */
export const GeoBoundingBoxCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessGeoBoundingBoxInput(val, true),
    INVALID_GEO_TABLE_INPUT,
    GeoBoundingBoxPostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid geo_bounding_box parameters",
  );

/** Validated `sqlite_geo_bounding_box` input shape. */
export type GeoBoundingBoxInput = z.infer<
  typeof GeoBoundingBoxPostPreprocessSchema
>;

/** MCP registration schema for `sqlite_geo_cluster`. */
export const GeoClusterSchema = z
  .object({
    ...directGeoTableAndCoordFields,
    ...directGeoClusterSpecificFields,
    ...directConvenienceFilterFields,
  })
  .strict();

const geoClusterPostFields = {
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
    .max(1000)
    .optional()
    .default(100)
    .describe("Maximum number of results to return"),
};

/** Strict Direct MCP post-preprocessing schema for `sqlite_geo_cluster`. */
export const GeoClusterDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    ...geoClusterPostFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_geo_cluster`. */
export const GeoClusterValidationSchema = buildValidatedPreprocessSchema(
  preprocessGeoClusterDirectInput,
  INVALID_GEO_TABLE_INPUT,
  GeoClusterDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid geo_cluster parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_geo_cluster`. */
export const GeoClusterPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    ...geoClusterPostFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_geo_cluster` with alias/container preprocessing. */
export const GeoClusterCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessGeoClusterInput(val, true),
    INVALID_GEO_TABLE_INPUT,
    GeoClusterPostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid geo_cluster parameters",
  );

/** Validated `sqlite_geo_cluster` input shape. */
export type GeoClusterInput = z.infer<typeof GeoClusterPostPreprocessSchema>;
