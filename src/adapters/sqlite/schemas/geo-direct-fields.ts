/**
 * Direct MCP Registration Field Dictionaries for Basic Geospatial Tools
 *
 * Pure Zod field dictionaries (no Code Mode string-to-number, blank-string,
 * Set/TypedArray, CSV, or unit-synonym coercions) used to compose top-level
 * `.strict()` MCP registration schemas (`GeoDistanceSchema`, `GeoNearbySchema`,
 * `GeoBoundingBoxSchema`, `GeoClusterSchema`) so `tools/list` exposes full
 * JSON Schema metadata and Direct MCP validates literal inputs deterministically.
 */

import { z } from "zod";
import { directConvenienceTableFields } from "./core/count-exists.js";
import {
  coerceDirectOptionalStringArray,
  directNullToUndefined,
} from "./core/direct-dirty-guards.js";

const coerceDirectOptionalGeoScalar = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

const optionalDirectGeoString = z.preprocess(
  directNullToUndefined,
  z.string().optional(),
);

const optionalDirectGeoColList = z.preprocess(
  coerceDirectOptionalStringArray,
  z.array(z.string()).optional(),
);

const optionalDirectGeoLat = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.number().min(-90).max(90).optional(),
);

const optionalDirectGeoLon = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.number().min(-180).max(180).optional(),
);

const optionalDirectGeoNonNegNumber = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.number().nonnegative().optional(),
);

const optionalDirectGeoLimit = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.number().int().nonnegative().max(1000).optional(),
);

const optionalDirectGeoGridSize = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.number().positive().max(360).optional(),
);

const optionalDirectGeoUnit = z.preprocess(
  directNullToUndefined,
  z.enum(["km", "miles", "meters"]).optional(),
);

const optionalDirectGeoLatOrCol = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.union([z.string(), z.number().min(-90).max(90)]).optional(),
);

const optionalDirectGeoLonOrCol = z.preprocess(
  coerceDirectOptionalGeoScalar,
  z.union([z.string(), z.number().min(-180).max(180)]).optional(),
);

/** Direct MCP distance unit registration fields shared by `sqlite_geo_distance` and `sqlite_geo_nearby`. */
export const directGeoUnitFields = {
  unit: optionalDirectGeoUnit.describe(
    "Unit of distance: km (default), miles, or meters",
  ),
  units: optionalDirectGeoUnit.describe("Alias for unit"),
  distanceUnit: optionalDirectGeoUnit.describe("Alias for unit"),
  distance_unit: optionalDirectGeoUnit.describe("Alias for unit"),
};

/** Direct MCP registration fields for `sqlite_geo_distance`. */
export const directGeoDistanceFields = {
  lat1: optionalDirectGeoLat.describe("Latitude of point 1 (-90 to 90)"),
  lat_1: optionalDirectGeoLat.describe("Alias for lat1"),
  latitude1: optionalDirectGeoLat.describe("Alias for lat1"),
  latitude_1: optionalDirectGeoLat.describe("Alias for lat1"),
  lon1: optionalDirectGeoLon.describe("Longitude of point 1 (-180 to 180)"),
  lon_1: optionalDirectGeoLon.describe("Alias for lon1"),
  lng1: optionalDirectGeoLon.describe("Alias for lon1"),
  lng_1: optionalDirectGeoLon.describe("Alias for lon1"),
  longitude1: optionalDirectGeoLon.describe("Alias for lon1"),
  longitude_1: optionalDirectGeoLon.describe("Alias for lon1"),
  lat2: optionalDirectGeoLat.describe("Latitude of point 2 (-90 to 90)"),
  lat_2: optionalDirectGeoLat.describe("Alias for lat2"),
  latitude2: optionalDirectGeoLat.describe("Alias for lat2"),
  latitude_2: optionalDirectGeoLat.describe("Alias for lat2"),
  lon2: optionalDirectGeoLon.describe("Longitude of point 2 (-180 to 180)"),
  lon_2: optionalDirectGeoLon.describe("Alias for lon2"),
  lng2: optionalDirectGeoLon.describe("Alias for lon2"),
  lng_2: optionalDirectGeoLon.describe("Alias for lon2"),
  longitude2: optionalDirectGeoLon.describe("Alias for lon2"),
  longitude_2: optionalDirectGeoLon.describe("Alias for lon2"),
  points: z
    .unknown()
    .optional()
    .describe(
      "Point pair [[lat1, lon1], [lat2, lon2]] or [lat1, lon1, lat2, lon2]",
    ),
  coordinates: z.unknown().optional().describe("Alias for points"),
  coords: z.unknown().optional().describe("Alias for points"),
  pair: z.unknown().optional().describe("Alias for points"),
  point1: z
    .unknown()
    .optional()
    .describe("First point shorthand ([lat, lon] or { lat, lon })"),
  point_1: z.unknown().optional().describe("Alias for point1"),
  p1: z.unknown().optional().describe("Alias for point1"),
  p_1: z.unknown().optional().describe("Alias for point1"),
  from: z.unknown().optional().describe("Alias for point1"),
  start: z.unknown().optional().describe("Alias for point1"),
  origin: z.unknown().optional().describe("Alias for point1"),
  source: z.unknown().optional().describe("Alias for point1"),
  point2: z
    .unknown()
    .optional()
    .describe("Second point shorthand ([lat, lon] or { lat, lon })"),
  point_2: z.unknown().optional().describe("Alias for point2"),
  p2: z.unknown().optional().describe("Alias for point2"),
  p_2: z.unknown().optional().describe("Alias for point2"),
  to: z.unknown().optional().describe("Alias for point2"),
  end: z.unknown().optional().describe("Alias for point2"),
  destination: z.unknown().optional().describe("Alias for point2"),
  dest: z.unknown().optional().describe("Alias for point2"),
  target: z.unknown().optional().describe("Alias for point2"),
  ...directGeoUnitFields,
};

/** Shared Direct MCP table, schema, and coordinate column registration fields. */
const directGeoTableAndCoordBaseFields = {
  ...directConvenienceTableFields,
  rel: optionalDirectGeoString.describe("Alias for table"),
  relation: optionalDirectGeoString.describe("Alias for table"),
  latColumn: optionalDirectGeoString.describe("Latitude column"),
  lat_column: optionalDirectGeoString.describe("Alias for latColumn"),
  latCol: optionalDirectGeoString.describe("Alias for latColumn"),
  lat_col: optionalDirectGeoString.describe("Alias for latColumn"),
  latitudeColumn: optionalDirectGeoString.describe("Alias for latColumn"),
  latitude_column: optionalDirectGeoString.describe("Alias for latColumn"),
  lonColumn: optionalDirectGeoString.describe("Longitude column"),
  lon_column: optionalDirectGeoString.describe("Alias for lonColumn"),
  lonCol: optionalDirectGeoString.describe("Alias for lonColumn"),
  lon_col: optionalDirectGeoString.describe("Alias for lonColumn"),
  lngCol: optionalDirectGeoString.describe("Alias for lonColumn"),
  lng_col: optionalDirectGeoString.describe("Alias for lonColumn"),
  lngColumn: optionalDirectGeoString.describe("Alias for lonColumn"),
  lng_column: optionalDirectGeoString.describe("Alias for lonColumn"),
  longitudeColumn: optionalDirectGeoString.describe("Alias for lonColumn"),
  longitude_column: optionalDirectGeoString.describe("Alias for lonColumn"),
  coordColumns: optionalDirectGeoColList.describe(
    "Coordinate column pair [latColumn, lonColumn]",
  ),
  coord_columns: optionalDirectGeoColList.describe("Alias for coordColumns"),
  coordinates: optionalDirectGeoColList.describe("Alias for coordColumns"),
  coords: optionalDirectGeoColList.describe("Alias for coordColumns"),
};

/** Direct MCP table, schema, and coordinate column registration fields for `sqlite_geo_nearby`. */
export const directGeoNearbyTableAndCoordFields = {
  ...directGeoTableAndCoordBaseFields,
  lat: optionalDirectGeoLatOrCol.describe(
    "Alias for latColumn (column name) or centerLat (latitude coordinate)",
  ),
  latitude: optionalDirectGeoLatOrCol.describe(
    "Alias for latColumn (column name) or centerLat (latitude coordinate)",
  ),
  lon: optionalDirectGeoLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
  lng: optionalDirectGeoLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
  longitude: optionalDirectGeoLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
};

/** Direct MCP table, schema, and coordinate column registration fields for `sqlite_geo_bounding_box` and `sqlite_geo_cluster`. */
export const directGeoTableAndCoordFields = {
  ...directGeoTableAndCoordBaseFields,
  lat: optionalDirectGeoString.describe("Alias for latColumn"),
  latitude: optionalDirectGeoString.describe("Alias for latColumn"),
  lon: optionalDirectGeoString.describe("Alias for lonColumn"),
  lng: optionalDirectGeoString.describe("Alias for lonColumn"),
  longitude: optionalDirectGeoString.describe("Alias for lonColumn"),
};

/** Direct MCP center, radius, and unit registration fields for `sqlite_geo_nearby`. */
export const directGeoNearbyCenterAndRadiusFields = {
  centerLat: optionalDirectGeoLat.describe("Center latitude (-90 to 90)"),
  center_lat: optionalDirectGeoLat.describe("Alias for centerLat"),
  centerLatitude: optionalDirectGeoLat.describe("Alias for centerLat"),
  center_latitude: optionalDirectGeoLat.describe("Alias for centerLat"),
  centerLon: optionalDirectGeoLon.describe("Center longitude (-180 to 180)"),
  center_lon: optionalDirectGeoLon.describe("Alias for centerLon"),
  centerLng: optionalDirectGeoLon.describe("Alias for centerLon"),
  center_lng: optionalDirectGeoLon.describe("Alias for centerLon"),
  centerLongitude: optionalDirectGeoLon.describe("Alias for centerLon"),
  center_longitude: optionalDirectGeoLon.describe("Alias for centerLon"),
  center: z
    .unknown()
    .optional()
    .describe("Center point shorthand ([lat, lon] or { lat, lon })"),
  point: z.unknown().optional().describe("Alias for center"),
  radius: optionalDirectGeoNonNegNumber.describe("Search radius (>= 0)"),
  rad: optionalDirectGeoNonNegNumber.describe("Alias for radius"),
  maxDistance: optionalDirectGeoNonNegNumber.describe("Alias for radius"),
  max_distance: optionalDirectGeoNonNegNumber.describe("Alias for radius"),
  distance: optionalDirectGeoNonNegNumber.describe("Alias for radius"),
  ...directGeoUnitFields,
};

/** Direct MCP limit registration fields shared across geo table tools. */
export const directGeoLimitFields = {
  limit: optionalDirectGeoLimit.describe(
    "Maximum number of results to return (default: 100)",
  ),
  maxResults: optionalDirectGeoLimit.describe("Alias for limit"),
  max_results: optionalDirectGeoLimit.describe("Alias for limit"),
  maxRows: optionalDirectGeoLimit.describe("Alias for limit"),
  max_rows: optionalDirectGeoLimit.describe("Alias for limit"),
  topK: optionalDirectGeoLimit.describe("Alias for limit"),
  top_k: optionalDirectGeoLimit.describe("Alias for limit"),
  max: optionalDirectGeoLimit.describe("Alias for limit"),
};

/** Direct MCP `returnColumns` registration fields for `sqlite_geo_nearby` and `sqlite_geo_bounding_box`. */
export const directGeoReturnColumnsFields = {
  returnColumns: optionalDirectGeoColList.describe(
    "Optional list of columns to return",
  ),
  return_columns: optionalDirectGeoColList.describe("Alias for returnColumns"),
  selectColumns: optionalDirectGeoColList.describe("Alias for returnColumns"),
  select_columns: optionalDirectGeoColList.describe("Alias for returnColumns"),
  columns: optionalDirectGeoColList.describe("Alias for returnColumns"),
  select: optionalDirectGeoColList.describe("Alias for returnColumns"),
  cols: optionalDirectGeoColList.describe("Alias for returnColumns"),
  fields: optionalDirectGeoColList.describe("Alias for returnColumns"),
  columnNames: optionalDirectGeoColList.describe("Alias for returnColumns"),
  column_names: optionalDirectGeoColList.describe("Alias for returnColumns"),
};

/** Direct MCP bounding box coordinate and shorthand registration fields for `sqlite_geo_bounding_box`. */
export const directGeoBoundsFields = {
  minLat: optionalDirectGeoLat.describe("Minimum latitude (must be <= maxLat)"),
  min_lat: optionalDirectGeoLat.describe("Alias for minLat"),
  minLatitude: optionalDirectGeoLat.describe("Alias for minLat"),
  min_latitude: optionalDirectGeoLat.describe("Alias for minLat"),
  south: optionalDirectGeoLat.describe("Alias for minLat"),
  maxLat: optionalDirectGeoLat.describe("Maximum latitude (must be >= minLat)"),
  max_lat: optionalDirectGeoLat.describe("Alias for maxLat"),
  maxLatitude: optionalDirectGeoLat.describe("Alias for maxLat"),
  max_latitude: optionalDirectGeoLat.describe("Alias for maxLat"),
  north: optionalDirectGeoLat.describe("Alias for maxLat"),
  minLon: optionalDirectGeoLon.describe(
    "Minimum longitude (can be > maxLon to cross antimeridian)",
  ),
  min_lon: optionalDirectGeoLon.describe("Alias for minLon"),
  minLng: optionalDirectGeoLon.describe("Alias for minLon"),
  min_lng: optionalDirectGeoLon.describe("Alias for minLon"),
  minLongitude: optionalDirectGeoLon.describe("Alias for minLon"),
  min_longitude: optionalDirectGeoLon.describe("Alias for minLon"),
  west: optionalDirectGeoLon.describe("Alias for minLon"),
  maxLon: optionalDirectGeoLon.describe("Maximum longitude"),
  max_lon: optionalDirectGeoLon.describe("Alias for maxLon"),
  maxLng: optionalDirectGeoLon.describe("Alias for maxLon"),
  max_lng: optionalDirectGeoLon.describe("Alias for maxLon"),
  maxLongitude: optionalDirectGeoLon.describe("Alias for maxLon"),
  max_longitude: optionalDirectGeoLon.describe("Alias for maxLon"),
  east: optionalDirectGeoLon.describe("Alias for maxLon"),
  bounds: z
    .unknown()
    .optional()
    .describe(
      "Bounding box shorthand ([minLat, maxLat, minLon, maxLon], 2 corner points, or bounds object)",
    ),
  bbox: z.unknown().optional().describe("Alias for bounds"),
  boundingBox: z.unknown().optional().describe("Alias for bounds"),
  bounding_box: z.unknown().optional().describe("Alias for bounds"),
};

/** Direct MCP grid size and cluster limit registration fields for `sqlite_geo_cluster`. */
export const directGeoClusterSpecificFields = {
  gridSize: optionalDirectGeoGridSize.describe(
    "Grid size in degrees (default: 0.1)",
  ),
  grid_size: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  cellSize: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  cell_size: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  grid: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  size: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  resolution: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  step: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  degree: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  degrees: optionalDirectGeoGridSize.describe("Alias for gridSize"),
  ...directGeoLimitFields,
  maxClusters: optionalDirectGeoLimit.describe("Alias for limit"),
  max_clusters: optionalDirectGeoLimit.describe("Alias for limit"),
};
