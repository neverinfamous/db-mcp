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
import { formatHandlerError } from "../../../utils/errors/index.js";
import {
  GeoDistanceSchema,
  GeoDistancePostPreprocessSchema,
  GeoDistanceValidationSchema,
  GeoNearbySchema,
  GeoNearbyPostPreprocessSchema,
  GeoNearbyValidationSchema,
  GeoBoundingBoxSchema,
  GeoBoundingBoxValidationSchema,
  GeoClusterSchema,
  GeoClusterValidationSchema,
  GeoDistanceOutputSchema,
  GeoWithinRadiusOutputSchema,
  GeoBoundingBoxOutputSchema,
  GeoClusterOutputSchema,
  preprocessGeoDistanceInput,
  preprocessGeoNearbyInput,
} from "../schemas/geo.js";
import { rowNumber } from "../../../utils/row-accessors.js";
import {
  KM_PER_DEGREE_LAT,
  haversineDistance,
  requireCoordinate,
  requireNumber,
  parseCoordinateValue,
  numericCoordSqlFilter,
  resolveGeoTableAndColumns,
} from "./geo-helpers.js";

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
        const input =
          _context.isCodeMode === true
            ? GeoDistancePostPreprocessSchema.parse(
                preprocessGeoDistanceInput(params, true),
              )
            : GeoDistanceValidationSchema.parse(params);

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
        const isCodeMode = _context.isCodeMode === true;
        const input = isCodeMode
          ? GeoNearbyPostPreprocessSchema.parse(
              preprocessGeoNearbyInput(params, true),
            )
          : GeoNearbyValidationSchema.parse(params);
        const queryParams: unknown[] = [];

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

        const condCols = input.conditions
          ?.filter((c) => c.isExpression !== true)
          .map((c) => c.column);

        const target = await resolveGeoTableAndColumns(
          adapter,
          input.table,
          input.latColumn,
          input.lonColumn,
          input.returnColumns,
          true,
          condCols,
          isCodeMode,
        );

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
          if (lonDelta > 180 || !Number.isFinite(lonDelta)) lonDelta = 180;
        }

        if (minLat < -90) minLat = -90;
        if (maxLat > 90) maxLat = 90;

        const minLon = centerLon - lonDelta;
        const maxLon = centerLon + lonDelta;
        let lonCondition = "";

        queryParams.push(minLat, maxLat);

        if (lonDelta >= 180) {
          lonCondition = `CAST(${target.safeLonCol} AS REAL) BETWEEN -180 AND 180`;
        } else if (minLon <= -180 || maxLon >= 180) {
          const nMin = minLon <= -180 ? minLon + 360 : minLon;
          const nMax = maxLon >= 180 ? maxLon - 360 : maxLon;
          if (nMin > nMax) {
            lonCondition = `(CAST(${target.safeLonCol} AS REAL) >= ? OR CAST(${target.safeLonCol} AS REAL) <= ?)`;
            queryParams.push(nMin, nMax);
          } else {
            lonCondition = `CAST(${target.safeLonCol} AS REAL) BETWEEN ? AND ?`;
            queryParams.push(nMin, nMax);
          }
        } else {
          lonCondition = `CAST(${target.safeLonCol} AS REAL) BETWEEN ? AND ?`;
          queryParams.push(minLon, maxLon);
        }

        let extraWhere = "";
        if (input.conditions !== undefined || input.whereClause !== undefined) {
          const normalizedConds = input.conditions?.map((cond) =>
            cond.isExpression === true
              ? cond
              : { ...cond, column: target.resolveColumnSql(cond.column) },
          );
          const { sql: wSql, params: wParams } = buildWhereClause(
            normalizedConds,
            getWhereClause(input),
          );
          if (wSql !== "") {
            extraWhere = ` AND (${wSql})`;
            queryParams.push(...wParams);
          }
        }

        const sql = `SELECT ${target.selectCols} FROM ${target.safeTable}
                  WHERE ${numericCoordSqlFilter(target.safeLatCol)}
                  AND ${numericCoordSqlFilter(target.safeLonCol)}
                  AND CAST(${target.safeLatCol} AS REAL) BETWEEN ? AND ?
                  AND ${lonCondition}${extraWhere}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        // Filter by exact distance
        const rows = result.rows ?? [];
        const nearby: Record<string, unknown>[] = [];

        let actualLatKey: string | undefined = target.actualLatKey;
        let actualLonKey: string | undefined = target.actualLonKey;
        if (rows.length > 0 && rows[0] !== undefined) {
          const lowerLat = target.actualLatKey.toLowerCase();
          const lowerLon = target.actualLonKey.toLowerCase();
          for (const k in rows[0]) {
            if (k.toLowerCase() === lowerLat) actualLatKey = k;
            if (k.toLowerCase() === lowerLon) actualLonKey = k;
          }
        }

        for (const row of rows) {
          const rawLat =
            actualLatKey !== undefined ? row[actualLatKey] : undefined;
          const rawLon =
            actualLonKey !== undefined ? row[actualLonKey] : undefined;

          const lat = parseCoordinateValue(rawLat, -90, 90);
          const lon = parseCoordinateValue(rawLon, -180, 180);
          if (lat === null || lon === null) continue;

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

        nearby.sort(
          (a, b) => rowNumber(a, "distance") - rowNumber(b, "distance"),
        );
        const limitedNearby = nearby.slice(0, input.limit);

        let results = limitedNearby;
        if (target.stripLat || target.stripLon) {
          results = results.map((row) => {
            const stripped: Record<string, unknown> = {};
            for (const k in row) {
              if (k !== "distance" && target.stripLat && actualLatKey !== undefined && k === actualLatKey) {
                continue;
              }
              if (k !== "distance" && target.stripLon && actualLonKey !== undefined && k === actualLonKey) {
                continue;
              }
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
        const input = GeoBoundingBoxValidationSchema.parse(params);
        const queryParams: unknown[] = [];

        const minLat = requireCoordinate(input.minLat, "minLat", -90, 90);
        const maxLat = requireCoordinate(input.maxLat, "maxLat", -90, 90);
        const minLon = requireCoordinate(input.minLon, "minLon", -180, 180);
        const maxLon = requireCoordinate(input.maxLon, "maxLon", -180, 180);

        const condCols = input.conditions
          ?.filter((c) => c.isExpression !== true)
          .map((c) => c.column);

        const target = await resolveGeoTableAndColumns(
          adapter,
          input.table,
          input.latColumn,
          input.lonColumn,
          input.returnColumns,
          false,
          condCols,
          _context.isCodeMode === true,
        );

        let lonCondition = `CAST(${target.safeLonCol} AS REAL) BETWEEN ? AND ?`;
        if (minLon > maxLon) {
          lonCondition = `(CAST(${target.safeLonCol} AS REAL) >= ? AND CAST(${target.safeLonCol} AS REAL) <= 180 OR CAST(${target.safeLonCol} AS REAL) <= ? AND CAST(${target.safeLonCol} AS REAL) >= -180)`;
        }

        queryParams.push(minLat, maxLat, minLon, maxLon);

        let extraWhere = "";
        if (input.conditions !== undefined || input.whereClause !== undefined) {
          const normalizedConds = input.conditions?.map((cond) =>
            cond.isExpression === true
              ? cond
              : { ...cond, column: target.resolveColumnSql(cond.column) },
          );
          const { sql: wSql, params: wParams } = buildWhereClause(
            normalizedConds,
            getWhereClause(input),
          );
          if (wSql !== "") {
            extraWhere = ` AND (${wSql})`;
            queryParams.push(...wParams);
          }
        }

        queryParams.push(input.limit);

        const sql = `SELECT ${target.selectCols} FROM ${target.safeTable}
                  WHERE ${numericCoordSqlFilter(target.safeLatCol)}
                  AND ${numericCoordSqlFilter(target.safeLonCol)}
                  AND CAST(${target.safeLatCol} AS REAL) BETWEEN ? AND ?
                  AND ${lonCondition}${extraWhere}
                  LIMIT ?`;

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
        const input = GeoClusterValidationSchema.parse(params);
        const queryParams: unknown[] = [];

        const condCols = input.conditions
          ?.filter((c) => c.isExpression !== true)
          .map((c) => c.column);

        const target = await resolveGeoTableAndColumns(
          adapter,
          input.table,
          input.latColumn,
          input.lonColumn,
          undefined,
          false,
          condCols,
          _context.isCodeMode === true,
        );

        const whereSection = (() => {
          const normalizedConds = input.conditions?.map((cond) =>
            cond.isExpression === true
              ? cond
              : { ...cond, column: target.resolveColumnSql(cond.column) },
          );
          const { sql: wSql, params: wParams } = buildWhereClause(
            normalizedConds,
            getWhereClause(input),
          );
          const validCoordsCond = `${numericCoordSqlFilter(target.safeLatCol)} AND ${numericCoordSqlFilter(target.safeLonCol)} AND CAST(${target.safeLatCol} AS REAL) BETWEEN -90 AND 90 AND CAST(${target.safeLonCol} AS REAL) BETWEEN -180 AND 180`;
          if (wSql !== "") {
            queryParams.push(...wParams);
            return `WHERE ${validCoordsCond} AND (${wSql})`;
          }
          return `WHERE ${validCoordsCond}`;
        })();

        const sql = `
WITH normalized_points AS (
  SELECT CAST(${target.safeLatCol} AS REAL) as _geo_lat, CAST(${target.safeLonCol} AS REAL) as _geo_lon, CAST(? AS REAL) as _g
  FROM ${target.safeTable} ${whereSection}
),
gridded_points AS (
  SELECT _geo_lat, _geo_lon,
    CASE WHEN _g >= 180.0 OR _geo_lat = 0 THEN 0.0
      WHEN _g <= 1e-12 THEN _geo_lat
      WHEN ROUND(_geo_lat / _g) * _g = 0 THEN 0.0
      ELSE ROUND(_geo_lat / _g) * _g END as grid_lat,
    CASE WHEN _g >= 360.0 THEN 0.0
      WHEN _g <= 1e-12 THEN (CASE WHEN ABS(_geo_lon) >= 180.0 THEN 180.0 WHEN _geo_lon = 0 THEN 0.0 ELSE _geo_lon END)
      WHEN (_g <= 180.0 AND ABS(_geo_lon) >= 180.0 - (_g / 2.0)) OR ROUND(_geo_lon / _g) * _g <= -180.0 OR ROUND(_geo_lon / _g) * _g >= 180.0 THEN 180.0
      WHEN ROUND(_geo_lon / _g) * _g = 0 THEN 0.0
      ELSE ROUND(_geo_lon / _g) * _g END as grid_lon
  FROM normalized_points
)
SELECT grid_lat, grid_lon, COUNT(*) as point_count, AVG(_geo_lat) as center_lat,
  AVG(CASE WHEN grid_lon > 90 AND _geo_lon < 0 THEN _geo_lon + 360 WHEN grid_lon < -90 AND _geo_lon > 0 THEN _geo_lon - 360 ELSE _geo_lon END) as center_lon
FROM gridded_points GROUP BY grid_lat, grid_lon ORDER BY point_count DESC, grid_lat ASC, grid_lon ASC LIMIT ?`;

        const result = await adapter.executeReadQuery(sql, [
          input.gridSize,
          ...queryParams,
          input.limit,
        ]);

        const rows = result.rows ?? [];
        const n = rows.length;
        const clusters: {
          clusterId: number;
          center: { latitude: number; longitude: number };
          pointCount: number;
        }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row !== undefined) {
            let centerLon = Number(row["center_lon"]) || 0;
            if (centerLon > 180) centerLon -= 360;
            else if (centerLon < -180) centerLon += 360;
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

        return { success: true, clusters };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
