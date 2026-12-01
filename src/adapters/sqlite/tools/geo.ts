/**
 * SQLite Geospatial Tools
 *
 * Basic geospatial operations using Haversine formula.
 * Works without SpatiaLite extension.
 * 4 tools total.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { setSafeOwnProp } from "../../sqlite-helpers.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import { readOnly } from "../../../utils/annotations.js";
import type { ErrorResponse } from "../../../utils/errors/index.js";
import { formatHandlerError } from "../../../utils/errors/index.js";
import {
  GeoDistanceSchema,
  GeoDistanceValidationSchema,
  GeoDistanceCodeModeValidationSchema,
  GeoNearbySchema,
  GeoNearbyValidationSchema,
  GeoNearbyCodeModeValidationSchema,
  GeoBoundingBoxSchema,
  GeoBoundingBoxValidationSchema,
  GeoBoundingBoxCodeModeValidationSchema,
  GeoClusterSchema,
  GeoClusterValidationSchema,
  GeoClusterCodeModeValidationSchema,
  GeoDistanceOutputSchema,
  GeoWithinRadiusOutputSchema,
  GeoBoundingBoxOutputSchema,
  GeoClusterOutputSchema,
} from "../schemas/geo.js";
import {
  buildGeoExtraWhere,
  haversineDistance,
  requireCoordinate,
  requireNumber,
  parseCoordinateValue,
  numericCoordSqlFilter,
  numericRangeExpr,
  computeNearbyBounds,
  mapGeoClusterRows,
  resolveGeoTableAndColumns,
  type ResolvedGeoTarget,
} from "./geo-helpers.js";
import { executeGeoNearbyBounded } from "./geo-nearby-helpers.js";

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
        // [INVARIANT] Gate Code Mode container/string/synonym/swapping heuristics
        // behind context.isCodeMode === true so Direct MCP validates literally.
        const isCodeMode = _context.isCodeMode === true;
        const input = isCodeMode
          ? GeoDistanceCodeModeValidationSchema.parse(params)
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

function extractGeoConditionColumns(
  conditions: { column: string; isExpression?: boolean | undefined }[] | undefined,
): string[] | undefined {
  return conditions
    ?.filter((c) => c.isExpression !== true)
    .map((c) => c.column);
}

function collectNearbyResults(
  rows: Record<string, unknown>[],
  target: ResolvedGeoTarget,
  centerLat: number,
  centerLon: number,
  radius: number,
  unit: "km" | "miles" | "meters",
  limit: number,
): Record<string, unknown>[] {
  let actualLatKey: string | undefined = target.actualLatKey;
  let actualLonKey: string | undefined = target.actualLonKey;
  if (rows.length > 0 && rows[0] !== undefined) {
    const lowerLat = target.actualLatKey.toLowerCase();
    const lowerLon = target.actualLonKey.toLowerCase();
    for (const k of Object.keys(rows[0])) {
      if (k.toLowerCase() === lowerLat) actualLatKey = k;
      if (k.toLowerCase() === lowerLon) actualLonKey = k;
    }
  }

  const nearby: { row: Record<string, unknown>; dist: number }[] = [];
  for (const row of rows) {
    const lat = parseCoordinateValue(actualLatKey !== undefined ? row[actualLatKey] : undefined, -90, 90);
    const lon = parseCoordinateValue(actualLonKey !== undefined ? row[actualLonKey] : undefined, -180, 180);
    if (lat === null || lon === null) continue;
    const distance = haversineDistance(centerLat, centerLon, lat, lon, unit);
    if (distance <= radius) {
      nearby.push({ row, dist: Math.round(distance * 1000) / 1000 });
    }
  }

  nearby.sort((a, b) => a.dist - b.dist);
  const limited = nearby.slice(0, limit).map(({ row, dist }) => {
    row["distance"] = dist;
    return row;
  });
  if (!target.stripLat && !target.stripLon) return limited;

  return limited.map((row) => {
    const stripped: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const dropLat = k !== "distance" && target.stripLat && k === actualLatKey;
      const dropLon = k !== "distance" && target.stripLon && k === actualLonKey;
      if (!dropLat && !dropLon) setSafeOwnProp(stripped, k, v);
    }
    return stripped;
  });
}

async function handleGeoNearby(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode container/string/synonym/swapping heuristics
    // behind context.isCodeMode === true so Direct MCP validates literally.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? GeoNearbyCodeModeValidationSchema.parse(params)
      : GeoNearbyValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const radius = requireNumber(input.radius, "radius");
    const centerLat = requireCoordinate(input.centerLat, "centerLat", -90, 90);
    const centerLon = requireCoordinate(input.centerLon, "centerLon", -180, 180);

    const target = await resolveGeoTableAndColumns(
      adapter, input.table, input.latColumn, input.lonColumn,
      input.returnColumns, true, extractGeoConditionColumns(input.conditions), isCodeMode,
    );

    if (input.limit <= 0) {
      return { success: true, rowCount: 0, results: [] };
    }

    const latExpr = numericRangeExpr(target.safeLatCol, target.latIsNumeric);
    const lonExpr = numericRangeExpr(target.safeLonCol, target.lonIsNumeric);
    const lonCondition = computeNearbyBounds(centerLat, centerLon, radius, input.unit, lonExpr, queryParams);
    const extraWhere = buildGeoExtraWhere(input, target, queryParams);
    const whereBody = `${latExpr} BETWEEN ? AND ?
                  AND ${lonCondition}
                  AND ${numericCoordSqlFilter(target.safeLatCol)}
                  AND ${numericCoordSqlFilter(target.safeLonCol)}${extraWhere}`;

    if (target.unshadowedRowid !== undefined) {
      const bounded = await executeGeoNearbyBounded({
        adapter,
        target,
        ridCol: target.unshadowedRowid,
        whereBody,
        baseParams: queryParams,
        centerLat,
        centerLon,
        radius,
        unit: input.unit,
        limit: input.limit,
      });
      if (bounded.supported) {
        return { success: true, rowCount: bounded.results.length, results: bounded.results };
      }
    }

    const sql = `SELECT ${target.selectCols} FROM ${target.safeTable} WHERE ${whereBody}`;
    const result = await adapter.executeReadQuery(sql, queryParams);
    const results = collectNearbyResults(result.rows ?? [], target, centerLat, centerLon, radius, input.unit, input.limit);
    return { success: true, rowCount: results.length, results };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (
      params: unknown,
      context: RequestContext,
    ): Promise<Record<string, unknown> | ErrorResponse> =>
      handleGeoNearby(adapter, params, context),
  };
}

async function handleGeoBoundingBox(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode container/string/synonym/swapping heuristics
    // behind context.isCodeMode === true so Direct MCP validates literally.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? GeoBoundingBoxCodeModeValidationSchema.parse(params)
      : GeoBoundingBoxValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const minLat = requireCoordinate(input.minLat, "minLat", -90, 90);
    const maxLat = requireCoordinate(input.maxLat, "maxLat", -90, 90);
    const minLon = requireCoordinate(input.minLon, "minLon", -180, 180);
    const maxLon = requireCoordinate(input.maxLon, "maxLon", -180, 180);

    const target = await resolveGeoTableAndColumns(
      adapter, input.table, input.latColumn, input.lonColumn,
      input.returnColumns, false, extractGeoConditionColumns(input.conditions), isCodeMode,
    );

    const latExpr = numericRangeExpr(target.safeLatCol, target.latIsNumeric);
    const lonExpr = numericRangeExpr(target.safeLonCol, target.lonIsNumeric);
    const lonCondition =
      minLon > maxLon
        ? `(${lonExpr} >= ? AND ${lonExpr} <= 180 OR ${lonExpr} <= ? AND ${lonExpr} >= -180)`
        : `${lonExpr} BETWEEN ? AND ?`;

    queryParams.push(minLat, maxLat, minLon, maxLon);
    const extraWhere = buildGeoExtraWhere(input, target, queryParams);
    queryParams.push(input.limit);

    const sql = `SELECT ${target.selectCols} FROM ${target.safeTable}
                  WHERE ${latExpr} BETWEEN ? AND ?
                  AND ${lonCondition}
                  AND ${numericCoordSqlFilter(target.safeLatCol)}
                  AND ${numericCoordSqlFilter(target.safeLonCol)}${extraWhere}
                  LIMIT ?`;

    const result = await adapter.executeReadQuery(sql, queryParams);
    return { success: true, rowCount: result.rows?.length ?? 0, results: result.rows ?? [] };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (
      params: unknown,
      context: RequestContext,
    ): Promise<Record<string, unknown> | ErrorResponse> =>
      handleGeoBoundingBox(adapter, params, context),
  };
}

async function handleGeoCluster(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode container/string/synonym/swapping heuristics
    // behind context.isCodeMode === true so Direct MCP validates literally.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? GeoClusterCodeModeValidationSchema.parse(params)
      : GeoClusterValidationSchema.parse(params);
    const queryParams: unknown[] = [];

    const target = await resolveGeoTableAndColumns(
      adapter,
      input.table,
      input.latColumn,
      input.lonColumn,
      undefined,
      false,
      extractGeoConditionColumns(input.conditions),
      isCodeMode,
    );

    const extraWhere = buildGeoExtraWhere(input, target, queryParams);
    const latExpr = numericRangeExpr(target.safeLatCol, target.latIsNumeric);
    const lonExpr = numericRangeExpr(target.safeLonCol, target.lonIsNumeric);
    const whereSection = `WHERE ${latExpr} BETWEEN -90 AND 90 AND ${lonExpr} BETWEEN -180 AND 180 AND ${numericCoordSqlFilter(target.safeLatCol)} AND ${numericCoordSqlFilter(target.safeLonCol)}${extraWhere}`;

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

    return {
      success: true,
      clusters: mapGeoClusterRows(result.rows ?? []),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (
      params: unknown,
      context: RequestContext,
    ): Promise<Record<string, unknown> | ErrorResponse> =>
      handleGeoCluster(adapter, params, context),
  };
}
