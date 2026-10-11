import { buildWhereClause, getWhereClause } from "../../../utils/where-clause.js";
/**
 * SQLite Geospatial Tools
 *
 * Basic geospatial operations using Haversine formula.
 * Works without SpatiaLite extension.
 * 4 tools total.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import { readOnly } from "../../../utils/annotations.js";
import { sanitizeIdentifier, createColumnList, parseTableReference } from "../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../utils/errors/index.js";
import {
  GeoDistanceSchema,
  GeoNearbySchema,
  GeoBoundingBoxSchema,
  GeoClusterSchema,
  GeoDistanceOutputSchema,
  GeoWithinRadiusOutputSchema,
  GeoBoundingBoxOutputSchema,
  GeoClusterOutputSchema,
} from "../schemas/geo.js";
import { rowNumber } from "../../../utils/row-accessors.js";
import { validateColumnsExist } from "./column-validation.js";

/**
 * Validate and narrow a numeric coordinate/parameter.
 * Returns the validated number (narrowing `number | undefined` → `number`)
 * so callers get a type-safe value without needing assertions.
 */
function requireCoordinate(
  value: number | undefined,
  name: string,
  min: number,
  max: number,
): number {
  if (value === undefined || isNaN(value)) {
    throw new ValidationError(
      `Invalid ${name}: value is not a valid number.`,
      "GEO_INVALID_COORDINATES"
    );
  }
  if (value < min || value > max) {
    throw new ValidationError(
      `Invalid ${name}: ${String(value)}. Must be between ${String(min)} and ${String(max)}.`,
      "GEO_INVALID_COORDINATES"
    );
  }
  return value;
}

/**
 * Validate and narrow a required numeric parameter (no range check).
 */
function requireNumber(value: number | undefined, name: string): number {
  if (value === undefined || isNaN(value)) {
    throw new ValidationError(
      `Invalid ${name}: value is not a valid number.`,
      "GEO_INVALID_COORDINATES"
    );
  }
  return value;
}

/**
 * Get all geo tools
 */
export function getGeoTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createGeoDistanceTool(),
    createGeoNearbyTool(adapter),
    createGeoBoundingBoxTool(adapter),
    createGeoClusterTool(adapter),
  ];
}

// Earth radius in different units
const EARTH_RADIUS = {
  km: 6371,
  miles: 3959,
  meters: 6371000,
};

/** Approximate km per degree of latitude */
const KM_PER_DEGREE_LAT = 111;

/**
 * Haversine formula for distance calculation
 */
function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  unit: "km" | "miles" | "meters",
): number {
  const R = EARTH_RADIUS[unit];
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return R * c;
}

/**
 * Calculate distance between two points
 */
function createGeoDistanceTool(): ToolDefinition {
  return {
    name: "sqlite_geo_distance",
    description:
      "Calculate the distance between two geographic points using Haversine formula.",
    group: "geo",
    inputSchema: GeoDistanceSchema,
    outputSchema: GeoDistanceOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Geo Distance"),
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = GeoDistanceSchema.parse(params);

        const lat1 = requireCoordinate(input.lat1, "lat1", -90, 90);
        const lon1 = requireCoordinate(input.lon1, "lon1", -180, 180);
        const lat2 = requireCoordinate(input.lat2, "lat2", -90, 90);
        const lon2 = requireCoordinate(input.lon2, "lon2", -180, 180);

        const distance = haversineDistance(lat1, lon1, lat2, lon2, input.unit);

        return Promise.resolve({
          success: true,
          distance: Math.round(distance * 1000) / 1000,
          unit: input.unit,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Find points within radius
 */
function createGeoNearbyTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_geo_nearby",
    description: "Find points within a radius of a center point.",
    group: "geo",
    inputSchema: GeoNearbySchema,
    outputSchema: GeoWithinRadiusOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Geo Nearby"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = GeoNearbySchema.parse(params);
        const queryParams: unknown[] = [];

        // Validate radius is a valid number
        const radius = requireNumber(input.radius, "radius");

        const centerLat = requireCoordinate(
          input.centerLat,
          "centerLat",
          -90,
          90,
        );
        const centerLon = requireCoordinate(
          input.centerLon,
          "centerLon",
          -180,
          180,
        );

        // Filter out computed columns like 'distance' from columns to select and validate
        const validReturnCols = input.returnColumns ? input.returnColumns.filter(c => c.toLowerCase() !== 'distance') : undefined;

        // Validate columns exist
        const colsToValidate = [input.latColumn, input.lonColumn];
        if (validReturnCols && validReturnCols.length > 0) colsToValidate.push(...validReturnCols);
        await validateColumnsExist(adapter, input.table, colsToValidate);

        // Validate and quote identifiers
        const table = sanitizeIdentifier(input.table);
        const latColumn = sanitizeIdentifier(input.latColumn);
        const lonColumn = sanitizeIdentifier(input.lonColumn);

        // Build select
        let selectCols = "*";
        if (validReturnCols && validReturnCols.length > 0) {
          const allCols = [
            ...validReturnCols,
            input.latColumn,
            input.lonColumn,
          ];
          selectCols = createColumnList(Array.from(new Set(allCols)));
        } else if (input.returnColumns && input.returnColumns.length > 0 && validReturnCols?.length === 0) {
           // User ONLY requested 'distance'. We still need to fetch lat/lon to compute it.
           selectCols = createColumnList([input.latColumn, input.lonColumn]);
        }

        // Calculate rough bounding box for pre-filtering
        const radiusKm =
          input.unit === "miles"
            ? radius * 1.60934
            : input.unit === "meters"
              ? radius / 1000
              : radius;
        const latDelta = radiusKm / KM_PER_DEGREE_LAT;
        
        let minLat = centerLat - latDelta;
        let maxLat = centerLat + latDelta;

        let lonDelta: number;
        if (minLat <= -90 || maxLat >= 90) {
          lonDelta = 180;
        } else {
          const extremeLat = Math.max(Math.abs(minLat), Math.abs(maxLat));
          lonDelta =
            radiusKm /
            (KM_PER_DEGREE_LAT * Math.cos((extremeLat * Math.PI) / 180));
          if (lonDelta > 180 || !isFinite(lonDelta)) lonDelta = 180;
        }

        if (minLat < -90) minLat = -90;
        if (maxLat > 90) maxLat = 90;

        const minLon = centerLon - lonDelta;
        const maxLon = centerLon + lonDelta;
        let lonCondition = "";
        
        queryParams.push(minLat, maxLat);

        if (lonDelta >= 180) {
          lonCondition = `${lonColumn} IS NOT NULL`;
        } else if (minLon < -180 || maxLon > 180) {
          const nMin = minLon < -180 ? minLon + 360 : minLon;
          const nMax = maxLon > 180 ? maxLon - 360 : maxLon;
          if (nMin > nMax) {
            lonCondition = `(CAST(${lonColumn} AS REAL) >= ? OR CAST(${lonColumn} AS REAL) <= ?)`;
            queryParams.push(nMin, nMax);
          } else {
            lonCondition = `CAST(${lonColumn} AS REAL) BETWEEN ? AND ?`;
            queryParams.push(nMin, nMax);
          }
        } else {
          lonCondition = `CAST(${lonColumn} AS REAL) BETWEEN ? AND ?`;
          queryParams.push(minLon, maxLon);
        }

        const sql = `SELECT ${selectCols} FROM ${table}
                  WHERE CAST(${latColumn} AS REAL) BETWEEN ? AND ?
                  AND ${lonCondition}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        // Filter by exact distance
        const rows = result.rows ?? [];
        const nearby: Record<string, unknown>[] = [];
        
        // Find actual keys returned by DB (case-insensitive)
        let actualLatKey: string | undefined;
        let actualLonKey: string | undefined;
        if (rows.length > 0) {
          const lowerLat = parseTableReference(input.latColumn).table.toLowerCase();
          const lowerLon = parseTableReference(input.lonColumn).table.toLowerCase();
          for (const k in rows[0]) {
            if (k.toLowerCase() === lowerLat) actualLatKey = k;
            if (k.toLowerCase() === lowerLon) actualLonKey = k;
          }
        }
        
        for (const row of rows) {
          const rawLat = actualLatKey ? row[actualLatKey] : undefined;
          const rawLon = actualLonKey ? row[actualLonKey] : undefined;
          
          if (rawLat == null || rawLon == null) continue;
          
          const lat = Number(rawLat);
          const lon = Number(rawLon);
          
          if (isNaN(lat) || isNaN(lon)) continue;
          
          const distance = haversineDistance(
            centerLat,
            centerLon,
            lat,
            lon,
            input.unit,
          );
          
          if (distance <= radius) {
            row["distance"] = Math.round(distance * 1000) / 1000;
            nearby.push(row);
          }
        }
        
        nearby.sort((a, b) => rowNumber(a, "distance") - rowNumber(b, "distance"));
        const limitedNearby = nearby.slice(0, input.limit);

        // Strip internally-added lat/lon columns when returnColumns was specified
        // and user didn't explicitly request them
        let results = limitedNearby;
        if (input.returnColumns && input.returnColumns.length > 0) {
          const requestedLower = new Set(input.returnColumns.map(c => parseTableReference(c).table.toLowerCase()));
          const stripLat = !requestedLower.has(parseTableReference(input.latColumn).table.toLowerCase());
          const stripLon = !requestedLower.has(parseTableReference(input.lonColumn).table.toLowerCase());
          if (stripLat || stripLon) results = results.map(row => {
            const stripped: Record<string, unknown> = {};
            for (const k in row) {
              if (stripLat && actualLatKey && k === actualLatKey) continue;
              if (stripLon && actualLonKey && k === actualLonKey) continue;
              stripped[k] = row[k];
            }
            return stripped;
          });
        }

        return {
          success: true,
          rowCount: results.length,
          results,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Find points within bounding box
 */
function createGeoBoundingBoxTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_geo_bounding_box",
    description: "Find points within a rectangular bounding box.",
    group: "geo",
    inputSchema: GeoBoundingBoxSchema,
    outputSchema: GeoBoundingBoxOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Geo Bounding Box"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = GeoBoundingBoxSchema.parse(params);
        const queryParams: unknown[] = [];

        const minLat = requireCoordinate(input.minLat, "minLat", -90, 90);
        const maxLat = requireCoordinate(input.maxLat, "maxLat", -90, 90);
        const minLon = requireCoordinate(input.minLon, "minLon", -180, 180);
        const maxLon = requireCoordinate(input.maxLon, "maxLon", -180, 180);

        // Validate columns exist
        const colsToValidate = [input.latColumn, input.lonColumn];
        if (input.returnColumns) colsToValidate.push(...input.returnColumns);
        await validateColumnsExist(adapter, input.table, colsToValidate);

        // Validate and quote identifiers
        const table = sanitizeIdentifier(input.table);
        const latColumn = sanitizeIdentifier(input.latColumn);
        const lonColumn = sanitizeIdentifier(input.lonColumn);

        // Build select
        let selectCols = "*";
        if (input.returnColumns && input.returnColumns.length > 0) {
          selectCols = createColumnList(input.returnColumns);
        }

        let lonCondition = `CAST(${lonColumn} AS REAL) BETWEEN ? AND ?`;
        if (minLon > maxLon) {
          lonCondition = `(CAST(${lonColumn} AS REAL) >= ? OR CAST(${lonColumn} AS REAL) <= ?)`;
        }

        const sql = `SELECT ${selectCols} FROM ${table}
                  WHERE CAST(${latColumn} AS REAL) BETWEEN ? AND ?
                  AND ${lonCondition}
                  LIMIT ?`;
        queryParams.push(minLat, maxLat, minLon, maxLon, input.limit);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows ?? [],
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Cluster points by grid
 */
function createGeoClusterTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_geo_cluster",
    description: "Cluster geographic points into grid cells.",
    group: "geo",
    inputSchema: GeoClusterSchema,
    outputSchema: GeoClusterOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Geo Cluster"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = GeoClusterSchema.parse(params);
        const queryParams: unknown[] = [];

        // Validate columns exist
        await validateColumnsExist(adapter, input.table, [input.latColumn, input.lonColumn]);

        // Validate and quote identifiers
        const table = sanitizeIdentifier(input.table);
        const latColumn = sanitizeIdentifier(input.latColumn);
        const lonColumn = sanitizeIdentifier(input.lonColumn);

        // Security: Validate WHERE clause if provided
        if (input.conditions || input.whereClause) {
          // validateWhereClause() removed
        }

        // Use a CTE to robustly handle dateline wrapping and grid generation.
        // We shift all longitudes to [0, 360) space for consistent grid clustering,
        // then shift the resulting grid centers back to [-180, 180).
        const whereSection = (() => {
          const { sql: wSql, params: wParams } = buildWhereClause(input.conditions, getWhereClause(input));
          const notNullCond = `${latColumn} IS NOT NULL AND ${lonColumn} IS NOT NULL`;
          if (wSql) {
            queryParams.push(...wParams);
            return `WHERE ${notNullCond} AND (${wSql})`;
          }
          return `WHERE ${notNullCond}`;
        })();

        const sql = `
WITH normalized_points AS (
  SELECT 
    *,
    CAST(${latColumn} AS REAL) as _geo_lat,
    CAST(${lonColumn} AS REAL) as _geo_lon,
    CASE WHEN CAST(${lonColumn} AS REAL) < 0 THEN CAST(${lonColumn} AS REAL) + 360 ELSE CAST(${lonColumn} AS REAL) END as lon_360
  FROM ${table}
  ${whereSection}
),
gridded_points AS (
  SELECT
    *,
    ROUND(_geo_lat / ?) * ? as grid_lat,
    CASE 
      WHEN ROUND(lon_360 / ?) * ? >= 360 THEN ROUND(lon_360 / ?) * ? - 360 
      ELSE ROUND(lon_360 / ?) * ? 
    END as grid_lon_360
  FROM normalized_points
),
final_grid AS (
  SELECT
    *,
    CASE WHEN grid_lon_360 > 180 THEN grid_lon_360 - 360 ELSE grid_lon_360 END as grid_lon
  FROM gridded_points
)
SELECT 
  grid_lat,
  grid_lon,
  COUNT(*) as point_count,
  AVG(_geo_lat) as center_lat,
  AVG(
    CASE 
      WHEN grid_lon > 90 AND _geo_lon < 0 THEN _geo_lon + 360
      WHEN grid_lon < -90 AND _geo_lon > 0 THEN _geo_lon - 360
      ELSE _geo_lon
    END
  ) as center_lon
FROM final_grid
GROUP BY grid_lat, grid_lon
ORDER BY point_count DESC
LIMIT ?`;

        const finalQueryParams = [
            ...queryParams,
            input.gridSize, input.gridSize,
            input.gridSize, input.gridSize,
            input.gridSize, input.gridSize,
            input.gridSize, input.gridSize,
            input.limit
        ];
        
        const result = await adapter.executeReadQuery(sql, finalQueryParams);

        // Transform raw SQL results to match output schema
        const rows = result.rows ?? [];
        const n = rows.length;
        const clusters: { clusterId: number; center: { latitude: number; longitude: number }; pointCount: number }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            let centerLon = Number(row["center_lon"]) || 0;
            // Normalize longitude back to [-180, 180] if it was shifted
            if (centerLon > 180) {
              centerLon -= 360;
            } else if (centerLon < -180) {
              centerLon += 360;
            }

            clusters.push({
              clusterId: i + 1,
              center: {
                latitude: Number(row["center_lat"]) || 0,
                longitude: centerLon,
              },
              pointCount: Number(row["point_count"]) || 0,
            });
          }
        }

        return {
          success: true,
          clusters,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
