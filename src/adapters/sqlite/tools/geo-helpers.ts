/**
 * Shared Geospatial Helper Utilities
 *
 * Math, coordinate parsing, parameter alias resolution, and identifier
 * resolution for SQLite basic geospatial tools.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { resolveAliases } from "../types.js";
import {
  InvalidIdentifierError,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import { ResourceNotFoundError, ValidationError } from "../../../utils/errors/index.js";
import { validateTableExists } from "./column-validation.js";

/** Earth radius in supported distance units */
export const EARTH_RADIUS = { km: 6371, miles: 3959, meters: 6371000 } as const;

/** Approximate km per degree of latitude */
export const KM_PER_DEGREE_LAT = 111;

const DECIMAL_NUMBER_REGEX = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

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
  const s = `TRIM(${safeCol})`;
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

export interface ResolvedGeoTarget {
  safeTable: string;
  resolvedTableName: string;
  safeLatCol: string;
  safeLonCol: string;
  actualLatKey: string;
  actualLonKey: string;
  selectCols: string;
  stripLat: boolean;
  stripLon: boolean;
  resolveColumnSql: (colRef: string) => string;
}

/**
 * Validate and resolve table, lat/lon columns, returnColumns, and optional condition columns.
 * Supports unquoted/quoted dotted table names (`dot.geo`, `.lead_geo`) and dotted column names (`my.lat`).
 */
export async function resolveGeoTableAndColumns(
  adapter: SqliteAdapter,
  tableName: string,
  latColumn: string,
  lonColumn: string,
  returnColumns?: string[],
  includeCoordColsInSelect = false,
  conditionColumns?: string[],
): Promise<ResolvedGeoTarget> {
  validateGeoIdentifierSyntax(tableName, "table");
  validateGeoIdentifierSyntax(latColumn, "column");
  validateGeoIdentifierSyntax(lonColumn, "column");

  if (returnColumns !== undefined) {
    for (const col of returnColumns) {
      const trimmedCol = col.trim();
      if (trimmedCol !== "*" && (!includeCoordColsInSelect || trimmedCol.toLowerCase() !== "distance")) {
        validateGeoIdentifierSyntax(col, "column");
      }
    }
  }
  if (conditionColumns !== undefined) {
    for (const col of conditionColumns) validateGeoIdentifierSyntax(col, "column");
  }

  const tableCheck = await validateTableExists(adapter, tableName);
  const schema = tableCheck.schema;
  const resolvedTable = tableCheck.table;

  const safeTable =
    schema !== ""
      ? `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(resolvedTable)}`
      : quoteSingleIdentifier(resolvedTable);

  // Fetch actual columns of the resolved table
  let pragmaQuery = "SELECT name FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = [resolvedTable];
  if (schema !== "") {
    pragmaQuery = "SELECT name FROM pragma_table_xinfo(?, ?)";
    pragmaParams.push(schema);
  }

  const colMap = new Map<string, string>();
  try {
    const pragmaResult = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    for (const row of pragmaResult.rows ?? []) {
      const colName = row["name"];
      if (typeof colName === "string") colMap.set(colName.toLowerCase(), colName);
    }
  } catch {
    // Fallback to describeTable below
  }

  if (colMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableName);
      for (const col of desc.columns ?? []) colMap.set(col.name.toLowerCase(), col.name);
    } catch {
      // Ignore describeTable fallback error
    }
  }

  let hasImplicitRowid: boolean | null = null;
  const checkImplicitRowid = async (): Promise<boolean> => {
    if (hasImplicitRowid !== null) return hasImplicitRowid;
    try {
      await adapter.executeReadQuery(`SELECT rowid FROM ${safeTable} LIMIT 0`);
      hasImplicitRowid = true;
    } catch {
      hasImplicitRowid = false;
    }
    return hasImplicitRowid;
  };

  const allColRefs = [
    latColumn,
    lonColumn,
    ...(returnColumns ?? []).filter((c) => c.trim() !== "*" && (!includeCoordColsInSelect || c.trim().toLowerCase() !== "distance")),
    ...(conditionColumns ?? []),
  ];
  const tablePrefix = `${resolvedTable.toLowerCase()}.`;
  const effectiveSchema = (schema !== "" ? schema : "main").toLowerCase();
  const extractCandidate = (colRef: string): { candidate: string; validQualifier: boolean } => {
    const rawUnquoted = unquoteIdentifier(colRef);
    if (rawUnquoted.toLowerCase().startsWith(tablePrefix) && rawUnquoted.length > tablePrefix.length) {
      return { candidate: unquoteIdentifier(rawUnquoted.slice(tablePrefix.length)), validQualifier: true };
    }
    const colParsed = parseTableReference(colRef.trim());
    if (colParsed.schema !== undefined && colParsed.schema !== "") {
      if (colParsed.schema.toLowerCase() === resolvedTable.toLowerCase()) {
        return { candidate: colParsed.table, validQualifier: true };
      }
      if (colParsed.schema.toLowerCase() === effectiveSchema) {
        if (colParsed.table.toLowerCase().startsWith(tablePrefix) && colParsed.table.length > tablePrefix.length) {
          return { candidate: unquoteIdentifier(colParsed.table.slice(tablePrefix.length)), validQualifier: true };
        }
        const innerParsed = parseTableReference(colParsed.table.trim());
        if (innerParsed.schema?.toLowerCase() === resolvedTable.toLowerCase()) {
          return { candidate: innerParsed.table, validQualifier: true };
        }
      }
      return {
        candidate: rawUnquoted,
        validQualifier: false,
      };
    }
    return { candidate: colParsed.schema === "" ? rawUnquoted : colParsed.table, validQualifier: true };
  };

  for (const ref of allColRefs) {
    const rawUnquoted = unquoteIdentifier(ref);
    if (colMap.has(rawUnquoted.toLowerCase())) continue;
    const { candidate, validQualifier } = extractCandidate(ref);
    if (validQualifier && !colMap.has(candidate.toLowerCase()) && /^(rowid|_rowid_|oid)$/i.test(candidate.trim())) {
      await checkImplicitRowid();
      break;
    }
  }

  const resolveActualColumn = (colRef: string): string => {
    const rawUnquoted = unquoteIdentifier(colRef);
    const directMatch =
      colMap.get(rawUnquoted.toLowerCase()) ??
      colMap.get(unquoteIdentifier(colRef.trim()).trim().toLowerCase());
    if (directMatch !== undefined) return directMatch;

    const { candidate, validQualifier } = extractCandidate(colRef);
    if (validQualifier) {
      const qualMatch = colMap.get(candidate.toLowerCase()) ?? colMap.get(candidate.trim().toLowerCase());
      if (qualMatch !== undefined) return qualMatch;
      if (hasImplicitRowid === true && /^(rowid|_rowid_|oid)$/i.test(candidate.trim())) {
        return candidate.trim().toLowerCase();
      }
    }

    throw new ResourceNotFoundError(
      `Column '${candidate}' not found in table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: candidate,
      },
    );
  };

  const actualLatKey = resolveActualColumn(latColumn);
  const actualLonKey = resolveActualColumn(lonColumn);
  const safeLatCol = quoteSingleIdentifier(actualLatKey);
  const safeLonCol = quoteSingleIdentifier(actualLonKey);

  if (conditionColumns !== undefined) {
    for (const col of conditionColumns) resolveActualColumn(col);
  }

  let selectCols = "*";
  let stripLat = false;
  let stripLon = false;

  if (returnColumns !== undefined && returnColumns.length > 0) {
    const nonWildcardCols = returnColumns.filter((c) => c.trim() !== "*");
    const colsToResolve = includeCoordColsInSelect
      ? nonWildcardCols.filter((c) => c.trim().toLowerCase() !== "distance")
      : nonWildcardCols;
    const resolvedReturnActual = colsToResolve.map((c) => resolveActualColumn(c));
    const hasWildcard = returnColumns.some((c) => c.trim() === "*");
    if (!hasWildcard) {
      const requestedLower = new Set(resolvedReturnActual.map((c) => c.toLowerCase()));
      const colsToSelect = includeCoordColsInSelect
        ? [...resolvedReturnActual, actualLatKey, actualLonKey]
        : resolvedReturnActual;
      if (includeCoordColsInSelect) {
        stripLat = !requestedLower.has(actualLatKey.toLowerCase());
        stripLon = !requestedLower.has(actualLonKey.toLowerCase());
      }
      if (colsToSelect.length > 0) {
        const seenLower = new Set<string>();
        const selectActual: string[] = [];
        for (const col of colsToSelect) {
          const lower = col.toLowerCase();
          if (!seenLower.has(lower)) {
            seenLower.add(lower);
            const q = quoteSingleIdentifier(col);
            selectActual.push(colMap.has(lower) ? q : `${q} AS ${q}`);
          }
        }
        selectCols = selectActual.join(", ");
      }
    } else {
      const implicitRowidCols = resolvedReturnActual.filter((c) => !colMap.has(c.toLowerCase()));
      if (implicitRowidCols.length > 0) {
        selectCols = [
          "*",
          ...implicitRowidCols.map((c) => {
            const q = quoteSingleIdentifier(c);
            return `${q} AS ${q}`;
          }),
        ].join(", ");
      }
    }
  }

  const resolveColumnSql = (colRef: string): string =>
    quoteSingleIdentifier(resolveActualColumn(colRef));

  return {
    safeTable,
    resolvedTableName: resolvedTable,
    safeLatCol,
    safeLonCol,
    actualLatKey,
    actualLonKey,
    selectCols,
    stripLat,
    stripLon,
    resolveColumnSql,
  };
}

/**
 * Normalize parameter aliases for sqlite_geo_distance.
 */
export function resolveGeoDistanceAliases(params: unknown): unknown {
  const aliased = resolveAliases(params, {
    latitude1: "lat1",
    longitude1: "lon1",
    lng1: "lon1",
    latitude2: "lat2",
    longitude2: "lon2",
    lng2: "lon2",
    units: "unit",
  });
  if (typeof aliased === "object" && aliased !== null && !Array.isArray(aliased)) {
    const rec = { ...(aliased as Record<string, unknown>) };
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      if (Array.isArray(pt) && pt.length >= 2) return [pt[0], pt[1]];
      if (typeof pt === "object" && pt !== null) {
        const p = pt as Record<string, unknown>;
        const lat = p["lat"] ?? p["latitude"];
        const lon = p["lon"] ?? p["lng"] ?? p["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    const p1 = extractPt(rec["point1"] ?? rec["from"]);
    if (p1) {
      rec["lat1"] ??= p1[0];
      rec["lon1"] ??= p1[1];
    }
    const p2 = extractPt(rec["point2"] ?? rec["to"]);
    if (p2) {
      rec["lat2"] ??= p2[0];
      rec["lon2"] ??= p2[1];
    }
    return rec;
  }
  return aliased;
}

/**
 * Normalize parameter aliases for table-based geo tools (nearby, bounding_box, cluster).
 */
export function resolveGeoTableAliases(params: unknown): unknown {
  let aliased = resolveAliases(params, {
    tableName: "table",
    name: "table",
    latCol: "latColumn",
    latitudeColumn: "latColumn",
    lonCol: "lonColumn",
    lngCol: "lonColumn",
    lngColumn: "lonColumn",
    longitudeColumn: "lonColumn",
    centerLatitude: "centerLat",
    centerLongitude: "centerLon",
    centerLng: "centerLon",
    minLatitude: "minLat",
    maxLatitude: "maxLat",
    minLongitude: "minLon",
    minLng: "minLon",
    maxLongitude: "maxLon",
    maxLng: "maxLon",
    south: "minLat",
    north: "maxLat",
    west: "minLon",
    east: "maxLon",
    grid: "gridSize",
    cellSize: "gridSize",
    size: "gridSize",
    resolution: "gridSize",
    selectColumns: "returnColumns",
    columns: "returnColumns",
    units: "unit",
  });
  aliased = resolveAliases(aliased, {
    condition: "conditions",
    filter: "conditions",
    where: "whereClause",
  });

  if (typeof aliased === "object" && aliased !== null && !Array.isArray(aliased)) {
    const rec = { ...(aliased as Record<string, unknown>) };
    const isColumnName = (v: unknown): boolean =>
      typeof v === "string" && v.trim() !== "" && !DECIMAL_NUMBER_REGEX.test(v.trim());

    for (const k of ["lat", "latitude"]) {
      if (rec[k] !== undefined) {
        if (
          rec["latColumn"] === undefined &&
          (isColumnName(rec[k]) ||
            (typeof rec[k] === "string" &&
              (rec["centerLat"] !== undefined || rec["radius"] === undefined)))
        ) {
          rec["latColumn"] = rec[k];
          rec[k] = undefined;
        } else if (rec["centerLat"] === undefined) {
          rec["centerLat"] = rec[k];
          rec[k] = undefined;
        }
      }
    }
    for (const k of ["lon", "lng", "longitude"]) {
      if (rec[k] !== undefined) {
        if (
          rec["lonColumn"] === undefined &&
          (isColumnName(rec[k]) ||
            (typeof rec[k] === "string" &&
              (rec["centerLon"] !== undefined || rec["radius"] === undefined)))
        ) {
          rec["lonColumn"] = rec[k];
          rec[k] = undefined;
        } else if (rec["centerLon"] === undefined) {
          rec["centerLon"] = rec[k];
          rec[k] = undefined;
        }
      }
    }

    const centerPt = rec["center"] ?? rec["point"];
    if (centerPt !== undefined) {
      if (Array.isArray(centerPt) && centerPt.length >= 2) {
        rec["centerLat"] ??= centerPt[0];
        rec["centerLon"] ??= centerPt[1];
      } else if (typeof centerPt === "object" && centerPt !== null) {
        const cp = centerPt as Record<string, unknown>;
        const cLat = cp["lat"] ?? cp["latitude"];
        const cLon = cp["lon"] ?? cp["lng"] ?? cp["longitude"];
        if (cLat !== undefined) rec["centerLat"] ??= cLat;
        if (cLon !== undefined) rec["centerLon"] ??= cLon;
      }
    }

    if (typeof rec["conditions"] === "string") {
      let isJsonObjOrArr = false;
      try {
        const parsed = JSON.parse(rec["conditions"]) as unknown;
        isJsonObjOrArr = Array.isArray(parsed) || (typeof parsed === "object" && parsed !== null);
      } catch {
        // Raw SQL WHERE string
      }
      if (!isJsonObjOrArr) {
        if (rec["whereClause"] === undefined) rec["whereClause"] = rec["conditions"];
        delete rec["conditions"];
      }
    } else if (rec["whereClause"] !== undefined && typeof rec["whereClause"] === "object" && rec["whereClause"] !== null) {
      if (rec["conditions"] === undefined) rec["conditions"] = rec["whereClause"];
      delete rec["whereClause"];
    }

    return rec;
  }

  return aliased;
}
