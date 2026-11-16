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
} from "./geo-math.js";
export {
  type ResolvedGeoTarget,
  buildGeoExtraWhere,
  parseGeoInput,
  resolveGeoTableAndColumns,
} from "./geo-target-resolver.js";
