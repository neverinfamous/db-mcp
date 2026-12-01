/**
 * Shared Geospatial Helper Utilities
 *
 * Barrel re-exporting math, coordinate parsing, identifier validation,
 * and target resolution helpers for SQLite basic geospatial tools.
 */

export {
  EARTH_RADIUS,
  KM_PER_DEGREE_LAT,
  haversineDistance,
  requireCoordinate,
  requireNumber,
  parseCoordinateValue,
  numericCoordSqlFilter,
  validateGeoIdentifierSyntax,
  numericRangeExpr,
  computeNearbyBounds,
  mapGeoClusterRows,
} from "./geo-math.js";
export {
  type ResolvedGeoTarget,
  buildGeoExtraWhere,
  resolveGeoTableAndColumns,
} from "./geo-target-resolver.js";
