/**
 * Shared MCP Registration Field Dictionaries for Geospatial Table Tools
 *
 * Pure Zod field definitions (no `.default()` injectors) used to compose
 * top-level `.strict()` MCP registration schemas (`GeoBoundingBoxSchema`,
 * `GeoClusterSchema`) so `tools/list` JSON Schema preserves full metadata.
 */

import { z } from "zod";
import { convenienceTableFields } from "./core/convenience.js";
import { coerceOptionalRegistrationString } from "./core/convenience-preprocess.js";
import {
  INVALID_GEO_TABLE_INPUT,
  coerceOptionalGeoRegistrationColumnList,
  coerceOptionalGeoRegistrationNumber,
  coerceOptionalGeoRegistrationUnit,
  isCleanNumericTypedArray,
  unwrapCleanArrayOrSet,
} from "./geo-coercion-helpers.js";

const optionalGeoRegString = z.preprocess(
  coerceOptionalRegistrationString,
  z.string().optional(),
);

const optionalGeoRegColList = z.preprocess(
  coerceOptionalGeoRegistrationColumnList,
  z.array(z.string()).optional(),
);

const optionalGeoRegLat = z.preprocess(
  coerceOptionalGeoRegistrationNumber,
  z.number().min(-90).max(90).optional(),
);

const optionalGeoRegLon = z.preprocess(
  coerceOptionalGeoRegistrationNumber,
  z.number().min(-180).max(180).optional(),
);

const optionalGeoRegLimit = z.preprocess(
  coerceOptionalGeoRegistrationNumber,
  z.number().int().nonnegative().optional(),
);

const optionalGeoRegGridSize = z.preprocess(
  coerceOptionalGeoRegistrationNumber,
  z.number().positive().max(360).optional(),
);

const optionalGeoRegNonNegNumber = z.preprocess(
  coerceOptionalGeoRegistrationNumber,
  z.number().nonnegative().optional(),
);

const optionalGeoRegUnit = z.preprocess(
  coerceOptionalGeoRegistrationUnit,
  z.enum(["km", "miles", "meters"]).optional(),
);

const coerceOptionalGeoRegistrationCoordOrCol = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  const arr = unwrapCleanArrayOrSet(val);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== undefined) {
    return arr.length === 1 ? arr[0] : val;
  }
  if (isCleanNumericTypedArray(val)) {
    const typed = Array.from(val);
    return typed.length === 1 ? typed[0] : val;
  }
  return val;
};

const optionalGeoRegLatOrCol = z.preprocess(
  coerceOptionalGeoRegistrationCoordOrCol,
  z.union([z.string(), z.number().min(-90).max(90)]).optional(),
);

const optionalGeoRegLonOrCol = z.preprocess(
  coerceOptionalGeoRegistrationCoordOrCol,
  z.union([z.string(), z.number().min(-180).max(180)]).optional(),
);

/** Table, schema, and non-ambiguous coordinate column registration fields. */
const geoTableAndCoordBaseFields = {
  ...convenienceTableFields,
  rel: optionalGeoRegString.describe("Alias for table"),
  relation: optionalGeoRegString.describe("Alias for table"),
  latColumn: optionalGeoRegString.describe("Latitude column"),
  lat_column: optionalGeoRegString.describe("Alias for latColumn"),
  latCol: optionalGeoRegString.describe("Alias for latColumn"),
  lat_col: optionalGeoRegString.describe("Alias for latColumn"),
  latitudeColumn: optionalGeoRegString.describe("Alias for latColumn"),
  latitude_column: optionalGeoRegString.describe("Alias for latColumn"),
  lonColumn: optionalGeoRegString.describe("Longitude column"),
  lon_column: optionalGeoRegString.describe("Alias for lonColumn"),
  lonCol: optionalGeoRegString.describe("Alias for lonColumn"),
  lon_col: optionalGeoRegString.describe("Alias for lonColumn"),
  lngCol: optionalGeoRegString.describe("Alias for lonColumn"),
  lng_col: optionalGeoRegString.describe("Alias for lonColumn"),
  lngColumn: optionalGeoRegString.describe("Alias for lonColumn"),
  lng_column: optionalGeoRegString.describe("Alias for lonColumn"),
  longitudeColumn: optionalGeoRegString.describe("Alias for lonColumn"),
  longitude_column: optionalGeoRegString.describe("Alias for lonColumn"),
  coordColumns: optionalGeoRegColList.describe(
    "Coordinate column pair [latColumn, lonColumn]",
  ),
  coord_columns: optionalGeoRegColList.describe("Alias for coordColumns"),
  coordinates: optionalGeoRegColList.describe("Alias for coordColumns"),
  coords: optionalGeoRegColList.describe("Alias for coordColumns"),
};

/** Table, schema, and coordinate column registration fields shared across bounding-box/cluster tools. */
export const geoTableAndCoordFields = {
  ...geoTableAndCoordBaseFields,
  lat: optionalGeoRegString.describe("Alias for latColumn"),
  latitude: optionalGeoRegString.describe("Alias for latColumn"),
  lon: optionalGeoRegString.describe("Alias for lonColumn"),
  lng: optionalGeoRegString.describe("Alias for lonColumn"),
  longitude: optionalGeoRegString.describe("Alias for lonColumn"),
};

/** Table, schema, and coordinate registration fields for `sqlite_geo_nearby`. */
export const geoNearbyTableAndCoordFields = {
  ...geoTableAndCoordBaseFields,
  lat: optionalGeoRegLatOrCol.describe(
    "Alias for latColumn (column name) or centerLat (latitude coordinate)",
  ),
  latitude: optionalGeoRegLatOrCol.describe(
    "Alias for latColumn (column name) or centerLat (latitude coordinate)",
  ),
  lon: optionalGeoRegLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
  lng: optionalGeoRegLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
  longitude: optionalGeoRegLonOrCol.describe(
    "Alias for lonColumn (column name) or centerLon (longitude coordinate)",
  ),
};

/** Distance unit registration fields shared by `sqlite_geo_distance` and `sqlite_geo_nearby`. */
export const geoUnitFields = {
  unit: optionalGeoRegUnit.describe(
    "Unit of distance: km (default), miles, or meters",
  ),
  units: optionalGeoRegUnit.describe("Alias for unit"),
  distanceUnit: optionalGeoRegUnit.describe("Alias for unit"),
  distance_unit: optionalGeoRegUnit.describe("Alias for unit"),
};

/** Registration fields for `sqlite_geo_distance`. */
export const geoDistanceFields = {
  lat1: optionalGeoRegLat.describe("Latitude of point 1 (-90 to 90)"),
  lat_1: optionalGeoRegLat.describe("Alias for lat1"),
  latitude1: optionalGeoRegLat.describe("Alias for lat1"),
  latitude_1: optionalGeoRegLat.describe("Alias for lat1"),
  lon1: optionalGeoRegLon.describe("Longitude of point 1 (-180 to 180)"),
  lon_1: optionalGeoRegLon.describe("Alias for lon1"),
  lng1: optionalGeoRegLon.describe("Alias for lon1"),
  lng_1: optionalGeoRegLon.describe("Alias for lon1"),
  longitude1: optionalGeoRegLon.describe("Alias for lon1"),
  longitude_1: optionalGeoRegLon.describe("Alias for lon1"),
  lat2: optionalGeoRegLat.describe("Latitude of point 2 (-90 to 90)"),
  lat_2: optionalGeoRegLat.describe("Alias for lat2"),
  latitude2: optionalGeoRegLat.describe("Alias for lat2"),
  latitude_2: optionalGeoRegLat.describe("Alias for lat2"),
  lon2: optionalGeoRegLon.describe("Longitude of point 2 (-180 to 180)"),
  lon_2: optionalGeoRegLon.describe("Alias for lon2"),
  lng2: optionalGeoRegLon.describe("Alias for lon2"),
  lng_2: optionalGeoRegLon.describe("Alias for lon2"),
  longitude2: optionalGeoRegLon.describe("Alias for lon2"),
  longitude_2: optionalGeoRegLon.describe("Alias for lon2"),
  points: z
    .unknown()
    .optional()
    .describe("Point pair [[lat1, lon1], [lat2, lon2]] or [lat1, lon1, lat2, lon2]"),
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
  ...geoUnitFields,
};

/** Center, radius, and unit registration fields for `sqlite_geo_nearby`. */
export const geoNearbyCenterAndRadiusFields = {
  centerLat: optionalGeoRegLat.describe("Center latitude (-90 to 90)"),
  center_lat: optionalGeoRegLat.describe("Alias for centerLat"),
  centerLatitude: optionalGeoRegLat.describe("Alias for centerLat"),
  center_latitude: optionalGeoRegLat.describe("Alias for centerLat"),
  centerLon: optionalGeoRegLon.describe("Center longitude (-180 to 180)"),
  center_lon: optionalGeoRegLon.describe("Alias for centerLon"),
  centerLng: optionalGeoRegLon.describe("Alias for centerLon"),
  center_lng: optionalGeoRegLon.describe("Alias for centerLon"),
  centerLongitude: optionalGeoRegLon.describe("Alias for centerLon"),
  center_longitude: optionalGeoRegLon.describe("Alias for centerLon"),
  center: z
    .unknown()
    .optional()
    .describe("Center point shorthand ([lat, lon] or { lat, lon })"),
  point: z.unknown().optional().describe("Alias for center"),
  radius: optionalGeoRegNonNegNumber.describe("Search radius (>= 0)"),
  rad: optionalGeoRegNonNegNumber.describe("Alias for radius"),
  maxDistance: optionalGeoRegNonNegNumber.describe("Alias for radius"),
  max_distance: optionalGeoRegNonNegNumber.describe("Alias for radius"),
  distance: optionalGeoRegNonNegNumber.describe("Alias for radius"),
  ...geoUnitFields,
};

/** Limit registration fields shared by geo table tools. */
export const geoLimitFields = {
  limit: optionalGeoRegLimit.describe(
    "Maximum number of results to return (default: 100)",
  ),
  maxResults: optionalGeoRegLimit.describe("Alias for limit"),
  max_results: optionalGeoRegLimit.describe("Alias for limit"),
  maxRows: optionalGeoRegLimit.describe("Alias for limit"),
  max_rows: optionalGeoRegLimit.describe("Alias for limit"),
  topK: optionalGeoRegLimit.describe("Alias for limit"),
  top_k: optionalGeoRegLimit.describe("Alias for limit"),
  max: optionalGeoRegLimit.describe("Alias for limit"),
};

/** Bounding box coordinate and shorthand registration fields for `sqlite_geo_bounding_box`. */
export const geoBoundsFields = {
  minLat: optionalGeoRegLat.describe("Minimum latitude (must be <= maxLat)"),
  min_lat: optionalGeoRegLat.describe("Alias for minLat"),
  minLatitude: optionalGeoRegLat.describe("Alias for minLat"),
  min_latitude: optionalGeoRegLat.describe("Alias for minLat"),
  south: optionalGeoRegLat.describe("Alias for minLat"),
  maxLat: optionalGeoRegLat.describe("Maximum latitude (must be >= minLat)"),
  max_lat: optionalGeoRegLat.describe("Alias for maxLat"),
  maxLatitude: optionalGeoRegLat.describe("Alias for maxLat"),
  max_latitude: optionalGeoRegLat.describe("Alias for maxLat"),
  north: optionalGeoRegLat.describe("Alias for maxLat"),
  minLon: optionalGeoRegLon.describe(
    "Minimum longitude (can be > maxLon to cross antimeridian)",
  ),
  min_lon: optionalGeoRegLon.describe("Alias for minLon"),
  minLng: optionalGeoRegLon.describe("Alias for minLon"),
  min_lng: optionalGeoRegLon.describe("Alias for minLon"),
  minLongitude: optionalGeoRegLon.describe("Alias for minLon"),
  min_longitude: optionalGeoRegLon.describe("Alias for minLon"),
  west: optionalGeoRegLon.describe("Alias for minLon"),
  maxLon: optionalGeoRegLon.describe("Maximum longitude"),
  max_lon: optionalGeoRegLon.describe("Alias for maxLon"),
  maxLng: optionalGeoRegLon.describe("Alias for maxLon"),
  max_lng: optionalGeoRegLon.describe("Alias for maxLon"),
  maxLongitude: optionalGeoRegLon.describe("Alias for maxLon"),
  max_longitude: optionalGeoRegLon.describe("Alias for maxLon"),
  east: optionalGeoRegLon.describe("Alias for maxLon"),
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

/** `returnColumns` registration fields for `sqlite_geo_bounding_box`. */
export const geoReturnColumnsFields = {
  returnColumns: optionalGeoRegColList.describe(
    "Optional list of columns to return",
  ),
  return_columns: optionalGeoRegColList.describe("Alias for returnColumns"),
  selectColumns: optionalGeoRegColList.describe("Alias for returnColumns"),
  select_columns: optionalGeoRegColList.describe("Alias for returnColumns"),
  columns: optionalGeoRegColList.describe("Alias for returnColumns"),
  select: optionalGeoRegColList.describe("Alias for returnColumns"),
  cols: optionalGeoRegColList.describe("Alias for returnColumns"),
  fields: optionalGeoRegColList.describe("Alias for returnColumns"),
  columnNames: optionalGeoRegColList.describe("Alias for returnColumns"),
  column_names: optionalGeoRegColList.describe("Alias for returnColumns"),
};

/** Grid size and cluster limit registration fields for `sqlite_geo_cluster`. */
export const geoClusterSpecificFields = {
  gridSize: optionalGeoRegGridSize.describe(
    "Grid size in degrees (default: 0.1)",
  ),
  grid_size: optionalGeoRegGridSize.describe("Alias for gridSize"),
  cellSize: optionalGeoRegGridSize.describe("Alias for gridSize"),
  cell_size: optionalGeoRegGridSize.describe("Alias for gridSize"),
  grid: optionalGeoRegGridSize.describe("Alias for gridSize"),
  size: optionalGeoRegGridSize.describe("Alias for gridSize"),
  resolution: optionalGeoRegGridSize.describe("Alias for gridSize"),
  step: optionalGeoRegGridSize.describe("Alias for gridSize"),
  degree: optionalGeoRegGridSize.describe("Alias for gridSize"),
  degrees: optionalGeoRegGridSize.describe("Alias for gridSize"),
  ...geoLimitFields,
  maxClusters: optionalGeoRegLimit.describe("Alias for limit"),
  max_clusters: optionalGeoRegLimit.describe("Alias for limit"),
};
