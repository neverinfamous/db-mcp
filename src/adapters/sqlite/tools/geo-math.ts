/**
 * Geospatial Math, Coordinate Parsing, and Identifier Validation Helpers
 */

import {
  InvalidIdentifierError,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import { ValidationError } from "../../../utils/errors/index.js";
import { DECIMAL_NUMBER_REGEX } from "../../../utils/type-guards.js";

export { DECIMAL_NUMBER_REGEX };

/** Earth radius in supported distance units */
export const EARTH_RADIUS = { km: 6371, miles: 3959, meters: 6371000 } as const;

/** Approximate km per degree of latitude */
export const KM_PER_DEGREE_LAT = 111;

/**
 * Haversine formula for geodetic distance calculation.
 */
export function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  unit: "km" | "miles" | "meters",
): number {
  const R = EARTH_RADIUS[unit];
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const lonDiff = lon2 - lon1;
  const dLon = (lonDiff * Math.PI) / 180;
  const cosLat1 = Math.abs(lat1) === 90 ? 0 : Math.cos((lat1 * Math.PI) / 180);
  const cosLat2 = Math.abs(lat2) === 90 ? 0 : Math.cos((lat2 * Math.PI) / 180);
  const sinHalfDLon = lonDiff % 360 === 0 ? 0 : Math.sin(dLon / 2);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    cosLat1 * cosLat2 * sinHalfDLon * sinHalfDLon;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  return R * c;
}

/**
 * Validate and narrow a numeric coordinate parameter.
 */
export function requireCoordinate(value: number | undefined, name: string, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new ValidationError(`Invalid ${name}: value is not a valid number.`, "GEO_INVALID_COORDINATES");
  }
  if (value < min || value > max) {
    throw new ValidationError(
      `Invalid ${name}: ${String(value)}. Must be between ${String(min)} and ${String(max)}.`,
      "GEO_INVALID_COORDINATES",
    );
  }
  return value;
}

/**
 * Validate and narrow a required numeric parameter (no range check).
 */
export function requireNumber(value: number | undefined, name: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new ValidationError(`Invalid ${name}: value is not a valid number.`, "GEO_INVALID_COORDINATES");
  }
  return value;
}

/**
 * Parse and validate a coordinate value retrieved from a database row.
 * Rejects empty/whitespace strings, hex literals, booleans, null/undefined,
 * NaN/Infinity, and out-of-range coordinates.
 */
export function parseCoordinateValue(raw: unknown, min: number, max: number): number | null {
  let num: number;
  if (typeof raw === "number") {
    num = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!DECIMAL_NUMBER_REGEX.test(trimmed)) return null;
    num = Number(trimmed);
  } else {
    return null;
  }
  return !Number.isFinite(num) || num < min || num > max ? null : num;
}

/**
 * SQL condition fragment ensuring a coordinate column holds a genuine numeric
 * or numeric-text value before `CAST(col AS REAL)` is evaluated (preventing
 * SQLite's `CAST('' AS REAL) = 0.0` and `CAST('abc' AS REAL) = 0.0` coercion).
 */
export function numericCoordSqlFilter(safeCol: string): string {
  const s = `TRIM(${safeCol}, ' ' || char(9, 10, 11, 12, 13))`;
  return `(${safeCol} IS NOT NULL AND (typeof(${safeCol}) IN ('integer', 'real') OR (typeof(${safeCol}) = 'text' AND ${s} != '' AND ${s} NOT GLOB '*[^0-9.+-eE]*' AND ${s} GLOB '*[0-9]*' AND ${s} NOT GLOB '*.*.*' AND ${s} NOT GLOB '*[eE]*[eE]*' AND ${s} NOT GLOB '*[eE]*.*' AND ${s} NOT GLOB '[eE]*' AND ${s} NOT GLOB '[-+][eE]*' AND ${s} NOT GLOB '.[eE]*' AND ${s} NOT GLOB '[-+].[eE]*' AND ${s} NOT GLOB '*[eE+-]' AND REPLACE(REPLACE(REPLACE(REPLACE(SUBSTR(${s}, 2), 'e+', 'e0'), 'e-', 'e0'), 'E+', 'e0'), 'E-', 'e0') NOT GLOB '*[+-]*')))`;
}

/**
 * Validate table or column identifier syntax before querying metadata.
 * Throws InvalidIdentifierError (mapped to INVALID_IDENTIFIER) on empty,
 * whitespace-only, trailing-dot, empty-schema, or null-byte identifiers.
 */
export function validateGeoIdentifierSyntax(identifier: string, kind: "table" | "column"): void {
  const rawUnquoted = unquoteIdentifier(identifier);
  if (rawUnquoted.trim() === "") {
    throw new InvalidIdentifierError(identifier, `${kind === "table" ? "Table" : "Column"} name cannot be empty`);
  }
  quoteSingleIdentifier(rawUnquoted);

  const parsed = parseTableReference(identifier);
  if (parsed.schema !== undefined) {
    if (parsed.table.trim() === "") {
      throw new InvalidIdentifierError(identifier, `${kind === "table" ? "Table" : "Column"} name cannot be empty`);
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "" || /^(""|''|``|\[\])\./.test(identifier.trim())) {
      if (parsed.schema.trim() === "") {
        throw new InvalidIdentifierError(identifier, "Qualifier name cannot be empty");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
}
