/**
 * Shared Geospatial Helper Utilities
 *
 * Math, coordinate parsing, parameter alias resolution, and identifier
 * resolution for SQLite basic geospatial tools.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { resolveAliases } from "../types.js";
import { splitQuotedCommaColumns } from "../schemas/geo.js";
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

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName);
  } catch (err: unknown) {
    if (
      err instanceof ResourceNotFoundError &&
      tableName.includes(".") &&
      !latColumn.includes(".")
    ) {
      const unquotedTbl = unquoteIdentifier(tableName.trim()).trim();
      const parsedTbl = parseTableReference(
        parseTableReference(tableName.trim()).schema !== undefined
          ? tableName.trim()
          : unquotedTbl,
      );
      const candSchema = unquoteIdentifier(latColumn.trim()).trim();
      if (
        parsedTbl.schema !== undefined &&
        parsedTbl.schema.trim() !== "" &&
        parsedTbl.table.trim() !== "" &&
        candSchema !== ""
      ) {
        try {
          tableCheck = await validateTableExists(
            adapter,
            `${quoteSingleIdentifier(candSchema)}.${quoteSingleIdentifier(parsedTbl.schema.trim())}`,
          );
          tableName = parsedTbl.schema.trim();
          latColumn = parsedTbl.table.trim();
        } catch {
          try {
            tableCheck = await validateTableExists(
              adapter,
              quoteSingleIdentifier(parsedTbl.schema.trim()),
            );
            tableName = parsedTbl.schema.trim();
            latColumn = `${parsedTbl.table.trim()}.${candSchema}`;
          } catch {
            try {
              const dottedTbl = `${parsedTbl.schema.trim()}.${parsedTbl.table.trim()}`;
              tableCheck = await validateTableExists(
                adapter,
                quoteSingleIdentifier(dottedTbl),
              );
              tableName = dottedTbl;
            } catch {
              throw err;
            }
          }
        }
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }
  const schema = tableCheck.schema;
  const resolvedTable = tableCheck.table;

  const safeTable =
    schema !== ""
      ? `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(resolvedTable)}`
      : quoteSingleIdentifier(resolvedTable);

  // Fetch actual columns of the resolved table
  let pragmaQuery = "SELECT name, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = [resolvedTable];
  if (schema !== "") {
    pragmaQuery = "SELECT name, hidden FROM pragma_table_xinfo(?, ?)";
    pragmaParams.push(schema);
  }

  const colMap = new Map<string, string>();
  const visibleCols: string[] = [];
  try {
    const pragmaResult = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    for (const row of pragmaResult.rows ?? []) {
      const colName = row["name"];
      const hidden = row["hidden"];
      if (typeof colName === "string") {
        colMap.set(colName.toLowerCase(), colName);
        if (hidden !== 1) visibleCols.push(colName);
      }
    }
  } catch {
    // Fallback to describeTable below
  }

  if (colMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableName);
      for (const col of desc.columns ?? []) {
        colMap.set(col.name.toLowerCase(), col.name);
        visibleCols.push(col.name);
      }
    } catch {
      // Ignore describeTable fallback error
    }
  }

  const implicitRowidMap = new Map<string, boolean>();
  const checkImplicitRowid = async (alias: string): Promise<boolean> => {
    const lower = alias.toLowerCase();
    const cached = implicitRowidMap.get(lower);
    if (cached !== undefined) return cached;
    try {
      await adapter.executeReadQuery(`SELECT ${lower} FROM ${safeTable} LIMIT 0`);
      implicitRowidMap.set(lower, true);
      return true;
    } catch {
      implicitRowidMap.set(lower, false);
      return false;
    }
  };

  const tablePrefix = `${resolvedTable.toLowerCase()}.`;
  const effectiveSchema = (schema !== "" ? schema : "main").toLowerCase();
  const schemaTablePrefix = `${effectiveSchema}.${tablePrefix}`;
  const extractCandidate = (colRef: string): { candidate: string; validQualifier: boolean } => {
    const rawUnquoted = unquoteIdentifier(colRef);
    if (rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) && rawUnquoted.length > schemaTablePrefix.length) {
      return { candidate: unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length)), validQualifier: true };
    }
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

  const isWildcardRef = (colRef: string): boolean => {
    const trimmed = colRef.trim();
    if (trimmed === "*") return true;
    const rawUnquoted = unquoteIdentifier(trimmed);
    if (colMap.has("*") || colMap.has(rawUnquoted.toLowerCase())) return false;
    const { candidate, validQualifier } = extractCandidate(trimmed);
    return validQualifier && candidate.trim() === "*";
  };

  const isDistanceSyntheticRef = (colRef: string): boolean => {
    if (!includeCoordColsInSelect) return false;
    const trimmed = colRef.trim();
    const rawUnquoted = unquoteIdentifier(trimmed);
    if (colMap.has(rawUnquoted.toLowerCase())) return false;
    if (trimmed.toLowerCase() === "distance") return true;
    const { candidate, validQualifier } = extractCandidate(trimmed);
    return (
      validQualifier &&
      !colMap.has(candidate.trim().toLowerCase()) &&
      candidate.trim().toLowerCase() === "distance"
    );
  };

  const allColRefs = [
    latColumn,
    lonColumn,
    ...(returnColumns ?? []).filter((c) => !isWildcardRef(c) && !isDistanceSyntheticRef(c)),
    ...(conditionColumns ?? []),
  ];

  for (const ref of allColRefs) {
    const rawUnquoted = unquoteIdentifier(ref);
    if (colMap.has(rawUnquoted.toLowerCase())) continue;
    const { candidate, validQualifier } = extractCandidate(ref);
    if (validQualifier && !colMap.has(candidate.toLowerCase()) && /^(rowid|_rowid_|oid)$/i.test(candidate.trim())) {
      await checkImplicitRowid(candidate.trim());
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
      const candLower = candidate.trim().toLowerCase();
      if (implicitRowidMap.get(candLower) === true && /^(rowid|_rowid_|oid)$/i.test(candLower)) {
        return candLower;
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

  const formatSafeSelectCol = (col: string): string => {
    const q = quoteSingleIdentifier(col);
    return `CASE WHEN typeof(${q}) = 'integer' AND (${q} > 9007199254740991 OR ${q} < -9007199254740991) THEN CAST(${q} AS TEXT) ELSE ${q} END AS ${q}`;
  };

  let selectCols =
    visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol).join(", ") : "*";
  let stripLat = false;
  let stripLon = false;

  if (returnColumns !== undefined && returnColumns.length > 0) {
    const nonWildcardCols = returnColumns.filter((c) => !isWildcardRef(c));
    const colsToResolve = nonWildcardCols.filter((c) => !isDistanceSyntheticRef(c));
    const resolvedReturnActual = colsToResolve.map((c) => resolveActualColumn(c));
    const hasWildcard = returnColumns.some((c) => isWildcardRef(c));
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
            selectActual.push(formatSafeSelectCol(col));
          }
        }
        selectCols = selectActual.join(", ");
      }
    } else {
      const implicitRowidCols = resolvedReturnActual.filter((c) => !colMap.has(c.toLowerCase()));
      if (implicitRowidCols.length > 0) {
        const seenImplicit = new Set<string>();
        const uniqueImplicitCols: string[] = [];
        for (const col of implicitRowidCols) {
          const lower = col.toLowerCase();
          if (!seenImplicit.has(lower)) {
            seenImplicit.add(lower);
            uniqueImplicitCols.push(col);
          }
        }
        const baseSelect =
          visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol) : ["*"];
        selectCols = [
          ...baseSelect,
          ...uniqueImplicitCols.map(formatSafeSelectCol),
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
    lat_1: "lat1", lon_1: "lon1", lng_1: "lon1",
    lat_2: "lat2", lon_2: "lon2", lng_2: "lon2",
    latitude1: "lat1", longitude1: "lon1", lng1: "lon1",
    latitude_1: "lat1", longitude_1: "lon1",
    latitude2: "lat2", longitude2: "lon2", lng2: "lon2",
    latitude_2: "lat2", longitude_2: "lon2",
    units: "unit", distanceUnit: "unit", distance_unit: "unit",
  });
  if (typeof aliased === "object" && aliased !== null && !Array.isArray(aliased)) {
    const rec = { ...(aliased as Record<string, unknown>) };
    const isSetLike = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const toTupleArray = (v: unknown): unknown[] | null => {
      if (Array.isArray(v)) return v as unknown[];
      if (isSetLike(v)) return Array.from(v);
      if (
        ArrayBuffer.isView(v) &&
        !(v instanceof DataView) &&
        !(v instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
      ) {
        return Array.from(v as unknown as ArrayLike<unknown>);
      }
      return null;
    };
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      const arr = toTupleArray(pt);
      if (arr !== null && arr.length >= 2) return [arr[0], arr[1]];
      if (typeof pt === "object" && pt !== null) {
        const p = pt as Record<string, unknown>;
        const lat = p["lat"] ?? p["latitude"];
        const lon = p["lon"] ?? p["lng"] ?? p["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    const ptsCollection = toTupleArray(
      rec["points"] ?? rec["coordinates"] ?? rec["coords"] ?? rec["pair"],
    );
    if (ptsCollection !== null) {
      if (ptsCollection.length >= 2) {
        const ep1 = extractPt(ptsCollection[0]);
        const ep2 = extractPt(ptsCollection[1]);
        if (ep1 && ep2) {
          rec["lat1"] ??= ep1[0];
          rec["lon1"] ??= ep1[1];
          rec["lat2"] ??= ep2[0];
          rec["lon2"] ??= ep2[1];
          if (typeof ptsCollection[2] === "string") {
            rec["unit"] ??= ptsCollection[2];
          }
        } else if (ptsCollection.length >= 4) {
          rec["lat1"] ??= ptsCollection[0];
          rec["lon1"] ??= ptsCollection[1];
          rec["lat2"] ??= ptsCollection[2];
          rec["lon2"] ??= ptsCollection[3];
          if (typeof ptsCollection[4] === "string") {
            rec["unit"] ??= ptsCollection[4];
          }
        }
      }
    }
    const p1 = extractPt(
      rec["point1"] ??
        rec["point_1"] ??
        rec["p1"] ??
        rec["p_1"] ??
        rec["from"] ??
        rec["start"] ??
        rec["origin"] ??
        rec["source"],
    );
    if (p1) { rec["lat1"] ??= p1[0]; rec["lon1"] ??= p1[1]; }
    const p2 = extractPt(
      rec["point2"] ??
        rec["point_2"] ??
        rec["p2"] ??
        rec["p_2"] ??
        rec["to"] ??
        rec["end"] ??
        rec["destination"] ??
        rec["dest"] ??
        rec["target"],
    );
    if (p2) { rec["lat2"] ??= p2[0]; rec["lon2"] ??= p2[1]; }
    return rec;
  }
  return aliased;
}

/**
 * Normalize parameter aliases for table-based geo tools (nearby, bounding_box, cluster).
 */
export function resolveGeoTableAliases(params: unknown): unknown {
  let aliased = resolveAliases(params, {
    tableName: "table", name: "table", tbl: "table", rel: "table", relation: "table",
    latCol: "latColumn", latitudeColumn: "latColumn",
    lonCol: "lonColumn", lngCol: "lonColumn", lngColumn: "lonColumn", longitudeColumn: "lonColumn",
    centerLatitude: "centerLat", centerLongitude: "centerLon", centerLng: "centerLon",
    minLatitude: "minLat", maxLatitude: "maxLat",
    minLongitude: "minLon", minLng: "minLon", maxLongitude: "maxLon", maxLng: "maxLon",
    south: "minLat", north: "maxLat", west: "minLon", east: "maxLon",
    grid: "gridSize", cellSize: "gridSize", size: "gridSize", resolution: "gridSize",
    step: "gridSize", degree: "gridSize", degrees: "gridSize",
    selectColumns: "returnColumns", columns: "returnColumns", select: "returnColumns",
    cols: "returnColumns", fields: "returnColumns", columnNames: "returnColumns",
    maxResults: "limit", maxRows: "limit", topK: "limit", max: "limit", maxClusters: "limit",
    rad: "radius", maxDistance: "radius", distance: "radius",
    units: "unit", distanceUnit: "unit", distance_unit: "unit",
  });
  aliased = resolveAliases(aliased, {
    condition: "conditions", filter: "conditions", where: "whereClause",
  });

  if (typeof aliased === "object" && aliased !== null && !Array.isArray(aliased)) {
    const rec = { ...(aliased as Record<string, unknown>) };
    const schemaVal = rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    if (
      typeof schemaVal === "string" &&
      typeof rec["table"] === "string" &&
      rec["table"].trim() !== ""
    ) {
      const cleanSchema = unquoteIdentifier(schemaVal.trim()).trim();
      const rawTable = rec["table"].trim();
      const parsedTable = parseTableReference(rawTable);
      if (cleanSchema === "") {
        rec["table"] = `"".${rawTable}`;
      } else if (
        parsedTable.schema === undefined ||
        parsedTable.schema === "" ||
        parsedTable.schema.toLowerCase() !== cleanSchema.toLowerCase()
      ) {
        const innerTable =
          parsedTable.schema?.toLowerCase() === cleanSchema.toLowerCase()
            ? parsedTable.table
            : parsedTable.schema !== undefined && parsedTable.schema !== ""
              ? `${parsedTable.schema}.${parsedTable.table}`
              : unquoteIdentifier(rawTable);
        rec["table"] = `${quoteSingleIdentifier(cleanSchema)}.${quoteSingleIdentifier(innerTable)}`;
      }
    }

    const isSetLike = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    if (isSetLike(rec["latColumn"])) {
      rec["latColumn"] = Array.from(rec["latColumn"]);
    }
    let coordCols =
      rec["coordColumns"] ??
      rec["coordinates"] ??
      rec["coords"] ??
      (Array.isArray(rec["latColumn"]) ? rec["latColumn"] : undefined);
    if (isSetLike(coordCols)) {
      coordCols = Array.from(coordCols);
    }
    if (typeof coordCols === "string") {
      const trimmedCoords = coordCols.trim();
      if (trimmedCoords.startsWith("[") && trimmedCoords.endsWith("]")) {
        try {
          const parsed = JSON.parse(trimmedCoords) as unknown;
          if (Array.isArray(parsed)) coordCols = parsed;
        } catch {
          // leave as-is
        }
      } else if (trimmedCoords.includes(",")) {
        coordCols = splitQuotedCommaColumns(trimmedCoords);
      }
    }
    if (
      Array.isArray(coordCols) &&
      coordCols.length >= 2 &&
      typeof coordCols[0] === "string" &&
      typeof coordCols[1] === "string"
    ) {
      if (Array.isArray(rec["latColumn"])) rec["latColumn"] = coordCols[0];
      else rec["latColumn"] ??= coordCols[0];
      rec["lonColumn"] ??= coordCols[1];
    }

    const isColumnName = (v: unknown): boolean =>
      typeof v === "string" && v.trim() !== "" && !DECIMAL_NUMBER_REGEX.test(v.trim());

    for (const k of ["lat", "latitude"]) {
      if (rec[k] !== undefined) {
        if (
          rec["latColumn"] === undefined &&
          (isColumnName(rec[k]) ||
            (typeof rec[k] === "string" && (rec["centerLat"] !== undefined || rec["radius"] === undefined)))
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
            (typeof rec[k] === "string" && (rec["centerLon"] !== undefined || rec["radius"] === undefined)))
        ) {
          rec["lonColumn"] = rec[k];
          rec[k] = undefined;
        } else if (rec["centerLon"] === undefined) {
          rec["centerLon"] = rec[k];
          rec[k] = undefined;
        }
      }
    }

    const toNumericTuple = (v: unknown): unknown[] | null => {
      if (Array.isArray(v)) return v as unknown[];
      if (isSetLike(v)) return Array.from(v);
      if (
        ArrayBuffer.isView(v) &&
        !(v instanceof DataView) &&
        !(v instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
      ) {
        return Array.from(v as unknown as ArrayLike<unknown>);
      }
      return null;
    };

    const splitQualifiedColumn = (
      colStr: string,
    ): { derivedTable: string; derivedCol: string } | null => {
      const trimmed = colStr.trim();
      let parsed1 = parseTableReference(trimmed);
      if (parsed1.schema === undefined && trimmed.includes(".")) {
        const unquoted = unquoteIdentifier(trimmed).trim();
        if (unquoted !== trimmed && unquoted.includes(".")) {
          parsed1 = parseTableReference(unquoted);
        }
      }
      if (
        parsed1.schema !== undefined &&
        parsed1.schema.trim() !== "" &&
        parsed1.table.trim() !== ""
      ) {
        let parsed2 = parseTableReference(parsed1.table.trim());
        if (parsed2.schema === undefined && parsed1.table.includes(".")) {
          const unquoted2 = unquoteIdentifier(parsed1.table.trim()).trim();
          if (unquoted2 !== parsed1.table.trim() && unquoted2.includes(".")) {
            parsed2 = parseTableReference(unquoted2);
          }
        }
        if (
          parsed2.schema !== undefined &&
          parsed2.schema.trim() !== "" &&
          parsed2.table.trim() !== ""
        ) {
          return {
            derivedTable: `${quoteSingleIdentifier(parsed1.schema.trim())}.${quoteSingleIdentifier(parsed2.schema.trim())}`,
            derivedCol: parsed2.table.trim(),
          };
        }
        return {
          derivedTable: parsed1.schema.trim(),
          derivedCol: parsed1.table.trim(),
        };
      }
      return null;
    };

    if (
      rec["table"] === undefined ||
      (typeof rec["table"] === "string" && rec["table"].trim() === "")
    ) {
      if (typeof rec["latColumn"] === "string") {
        const splitLat = splitQualifiedColumn(rec["latColumn"]);
        if (splitLat !== null) {
          rec["table"] = splitLat.derivedTable;
          rec["latColumn"] = splitLat.derivedCol;
        }
      }
      if (
        (rec["table"] === undefined ||
          (typeof rec["table"] === "string" && rec["table"].trim() === "")) &&
        typeof rec["lonColumn"] === "string"
      ) {
        const splitLon = splitQualifiedColumn(rec["lonColumn"]);
        if (splitLon !== null) {
          rec["table"] = splitLon.derivedTable;
          rec["lonColumn"] = splitLon.derivedCol;
        }
      }
      if (
        typeof schemaVal === "string" &&
        typeof rec["table"] === "string" &&
        rec["table"].trim() !== ""
      ) {
        const cleanSchema = unquoteIdentifier(schemaVal.trim()).trim();
        const rawTable = rec["table"].trim();
        const parsedTable = parseTableReference(rawTable);
        if (cleanSchema === "") {
          rec["table"] = `"".${rawTable}`;
        } else if (
          parsedTable.schema === undefined ||
          parsedTable.schema === "" ||
          parsedTable.schema.toLowerCase() !== cleanSchema.toLowerCase()
        ) {
          const innerTable =
            parsedTable.schema?.toLowerCase() === cleanSchema.toLowerCase()
              ? parsedTable.table
              : parsedTable.schema !== undefined && parsedTable.schema !== ""
                ? `${parsedTable.schema}.${parsedTable.table}`
                : unquoteIdentifier(rawTable);
          rec["table"] = `${quoteSingleIdentifier(cleanSchema)}.${quoteSingleIdentifier(innerTable)}`;
        }
      }
    } else if (
      typeof rec["table"] === "string" &&
      typeof rec["latColumn"] === "string" &&
      rec["lonColumn"] === undefined
    ) {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (
        splitTbl !== null &&
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())
      ) {
        rec["lonColumn"] = rec["latColumn"];
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    } else if (
      typeof rec["table"] === "string" &&
      rec["latColumn"] === undefined &&
      typeof rec["lonColumn"] === "string"
    ) {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (
        splitTbl !== null &&
        !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())
      ) {
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    }

    const centerPt = rec["center"] ?? rec["point"];
    if (centerPt !== undefined) {
      const centerTuple = toNumericTuple(centerPt);
      if (centerTuple !== null && centerTuple.length >= 2) {
        rec["centerLat"] ??= centerTuple[0];
        rec["centerLon"] ??= centerTuple[1];
      } else if (typeof centerPt === "object" && centerPt !== null) {
        const cp = centerPt as Record<string, unknown>;
        const cLat = cp["lat"] ?? cp["latitude"];
        const cLon = cp["lon"] ?? cp["lng"] ?? cp["longitude"];
        if (cLat !== undefined) rec["centerLat"] ??= cLat;
        if (cLon !== undefined) rec["centerLon"] ??= cLon;
      }
    }

    const boundsVal = rec["bounds"] ?? rec["bbox"] ?? rec["boundingBox"];
    if (boundsVal !== undefined) {
      const boundsTuple = toNumericTuple(boundsVal);
      if (boundsTuple !== null && boundsTuple.length >= 4) {
        rec["minLat"] ??= boundsTuple[0];
        rec["maxLat"] ??= boundsTuple[1];
        rec["minLon"] ??= boundsTuple[2];
        rec["maxLon"] ??= boundsTuple[3];
      } else if (typeof boundsVal === "object" && boundsVal !== null) {
        const bp = boundsVal as Record<string, unknown>;
        const bMinLat =
          bp["minLat"] ?? bp["min_lat"] ?? bp["minLatitude"] ?? bp["min_latitude"] ?? bp["south"];
        const bMaxLat =
          bp["maxLat"] ?? bp["max_lat"] ?? bp["maxLatitude"] ?? bp["max_latitude"] ?? bp["north"];
        const bMinLon =
          bp["minLon"] ??
          bp["min_lon"] ??
          bp["minLng"] ??
          bp["min_lng"] ??
          bp["minLongitude"] ??
          bp["min_longitude"] ??
          bp["west"];
        const bMaxLon =
          bp["maxLon"] ??
          bp["max_lon"] ??
          bp["maxLng"] ??
          bp["max_lng"] ??
          bp["maxLongitude"] ??
          bp["max_longitude"] ??
          bp["east"];
        if (bMinLat !== undefined) rec["minLat"] ??= bMinLat;
        if (bMaxLat !== undefined) rec["maxLat"] ??= bMaxLat;
        if (bMinLon !== undefined) rec["minLon"] ??= bMinLon;
        if (bMaxLon !== undefined) rec["maxLon"] ??= bMaxLon;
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
    } else if (rec["whereClause"] !== undefined) {
      if (typeof rec["whereClause"] === "object" && rec["whereClause"] !== null) {
        if (rec["conditions"] === undefined) rec["conditions"] = rec["whereClause"];
        delete rec["whereClause"];
      } else if (typeof rec["whereClause"] === "string" && rec["conditions"] === undefined) {
        const trimmedWhere = rec["whereClause"].trim();
        if (
          (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
          (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
        ) {
          try {
            const parsed = JSON.parse(trimmedWhere) as unknown;
            if (Array.isArray(parsed) || (typeof parsed === "object" && parsed !== null)) {
              rec["conditions"] = parsed;
              delete rec["whereClause"];
            }
          } catch {
            // Leave as SQL whereClause
          }
        }
      }
    }

    return rec;
  }

  return aliased;
}
