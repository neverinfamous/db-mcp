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
  coerceOptionalGeoRegistrationColumnList,
  coerceOptionalGeoRegistrationNumber,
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

/** Table, schema, and coordinate column registration fields shared across geo table tools. */
export const geoTableAndCoordFields = {
  ...convenienceTableFields,
  rel: optionalGeoRegString.describe("Alias for table"),
  relation: optionalGeoRegString.describe("Alias for table"),
  latColumn: optionalGeoRegString.describe("Latitude column"),
  lat_column: optionalGeoRegString.describe("Alias for latColumn"),
  latCol: optionalGeoRegString.describe("Alias for latColumn"),
  lat_col: optionalGeoRegString.describe("Alias for latColumn"),
  latitudeColumn: optionalGeoRegString.describe("Alias for latColumn"),
  latitude_column: optionalGeoRegString.describe("Alias for latColumn"),
  lat: optionalGeoRegString.describe("Alias for latColumn"),
  latitude: optionalGeoRegString.describe("Alias for latColumn"),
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
  lon: optionalGeoRegString.describe("Alias for lonColumn"),
  lng: optionalGeoRegString.describe("Alias for lonColumn"),
  longitude: optionalGeoRegString.describe("Alias for lonColumn"),
  coordColumns: optionalGeoRegColList.describe(
    "Coordinate column pair [latColumn, lonColumn]",
  ),
  coord_columns: optionalGeoRegColList.describe("Alias for coordColumns"),
  coordinates: optionalGeoRegColList.describe("Alias for coordColumns"),
  coords: optionalGeoRegColList.describe("Alias for coordColumns"),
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
