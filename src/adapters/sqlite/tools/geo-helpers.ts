/**
 * Shared Geospatial Helper Utilities
 *
 * Math, coordinate parsing, parameter alias resolution, and identifier
 * resolution for SQLite basic geospatial tools.
 */

import { resolveAliases } from "../types.js";
import { splitQuotedCommaColumns } from "../schemas/geo.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";
import { DECIMAL_NUMBER_REGEX } from "./geo-math.js";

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
  resolveGeoTableAndColumns,
} from "./geo-target-resolver.js";

function isSetLike(v: unknown): v is Iterable<unknown> {
  return v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
}

function toTupleArray(v: unknown): unknown[] | null {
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
}

function applySchemaPrefixToTable(rec: Record<string, unknown>, schemaVal: unknown): void {
  if (typeof schemaVal !== "string" || typeof rec["table"] !== "string" || rec["table"].trim() === "") {
    return;
  }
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

function splitQualifiedColumn(colStr: string): { derivedTable: string; derivedCol: string } | null {
  const trimmed = colStr.trim();
  let parsed1 = parseTableReference(trimmed);
  if (parsed1.schema === undefined && trimmed.includes(".")) {
    const unquoted = unquoteIdentifier(trimmed).trim();
    if (unquoted !== trimmed && unquoted.includes(".")) {
      parsed1 = parseTableReference(unquoted);
    }
  }
  if (parsed1.schema !== undefined && parsed1.schema.trim() !== "" && parsed1.table.trim() !== "") {
    let parsed2 = parseTableReference(parsed1.table.trim());
    if (parsed2.schema === undefined && parsed1.table.includes(".")) {
      const unquoted2 = unquoteIdentifier(parsed1.table.trim()).trim();
      if (unquoted2 !== parsed1.table.trim() && unquoted2.includes(".")) {
        parsed2 = parseTableReference(unquoted2);
      }
    }
    if (parsed2.schema !== undefined && parsed2.schema.trim() !== "" && parsed2.table.trim() !== "") {
      return {
        derivedTable: `${quoteSingleIdentifier(parsed1.schema.trim())}.${quoteSingleIdentifier(parsed2.schema.trim())}`,
        derivedCol: parsed2.table.trim(),
      };
    }
    return { derivedTable: parsed1.schema.trim(), derivedCol: parsed1.table.trim() };
  }
  return null;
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
  if (isRecord(aliased)) {
    const rec: Record<string, unknown> = { ...aliased };
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      const arr = toTupleArray(pt);
      if (arr !== null && arr.length >= 2) return [arr[0], arr[1]];
      if (isRecord(pt)) {
        const lat = pt["lat"] ?? pt["latitude"];
        const lon = pt["lon"] ?? pt["lng"] ?? pt["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    const ptsCollection = toTupleArray(rec["points"] ?? rec["coordinates"] ?? rec["coords"] ?? rec["pair"]);
    if (ptsCollection !== null && ptsCollection.length >= 2) {
      const ep1 = extractPt(ptsCollection[0]);
      const ep2 = extractPt(ptsCollection[1]);
      if (ep1 && ep2) {
        rec["lat1"] ??= ep1[0];
        rec["lon1"] ??= ep1[1];
        rec["lat2"] ??= ep2[0];
        rec["lon2"] ??= ep2[1];
        if (typeof ptsCollection[2] === "string") rec["unit"] ??= ptsCollection[2];
      } else if (ptsCollection.length >= 4) {
        rec["lat1"] ??= ptsCollection[0];
        rec["lon1"] ??= ptsCollection[1];
        rec["lat2"] ??= ptsCollection[2];
        rec["lon2"] ??= ptsCollection[3];
        if (typeof ptsCollection[4] === "string") rec["unit"] ??= ptsCollection[4];
      }
    }
    const p1 = extractPt(
      rec["point1"] ?? rec["point_1"] ?? rec["p1"] ?? rec["p_1"] ?? rec["from"] ?? rec["start"] ?? rec["origin"] ?? rec["source"],
    );
    if (p1) { rec["lat1"] ??= p1[0]; rec["lon1"] ??= p1[1]; }
    const p2 = extractPt(
      rec["point2"] ?? rec["point_2"] ?? rec["p2"] ?? rec["p_2"] ?? rec["to"] ?? rec["end"] ?? rec["destination"] ?? rec["dest"] ?? rec["target"],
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

  if (isRecord(aliased)) {
    const rec: Record<string, unknown> = { ...aliased };
    const schemaVal = rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    applySchemaPrefixToTable(rec, schemaVal);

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
    if (Array.isArray(coordCols) && coordCols.length >= 2 && typeof coordCols[0] === "string" && typeof coordCols[1] === "string") {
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
          (isColumnName(rec[k]) || (typeof rec[k] === "string" && (rec["centerLat"] !== undefined || rec["radius"] === undefined)))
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
          (isColumnName(rec[k]) || (typeof rec[k] === "string" && (rec["centerLon"] !== undefined || rec["radius"] === undefined)))
        ) {
          rec["lonColumn"] = rec[k];
          rec[k] = undefined;
        } else if (rec["centerLon"] === undefined) {
          rec["centerLon"] = rec[k];
          rec[k] = undefined;
        }
      }
    }

    if (rec["table"] === undefined || (typeof rec["table"] === "string" && rec["table"].trim() === "")) {
      if (typeof rec["latColumn"] === "string") {
        const splitLat = splitQualifiedColumn(rec["latColumn"]);
        if (splitLat !== null) {
          rec["table"] = splitLat.derivedTable;
          rec["latColumn"] = splitLat.derivedCol;
        }
      }
      if ((rec["table"] === undefined || (typeof rec["table"] === "string" && rec["table"].trim() === "")) && typeof rec["lonColumn"] === "string") {
        const splitLon = splitQualifiedColumn(rec["lonColumn"]);
        if (splitLon !== null) {
          rec["table"] = splitLon.derivedTable;
          rec["lonColumn"] = splitLon.derivedCol;
        }
      }
      applySchemaPrefixToTable(rec, schemaVal);
    } else if (typeof rec["table"] === "string" && typeof rec["latColumn"] === "string" && rec["lonColumn"] === undefined) {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (splitTbl !== null && !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())) {
        rec["lonColumn"] = rec["latColumn"];
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    } else if (typeof rec["table"] === "string" && rec["latColumn"] === undefined && typeof rec["lonColumn"] === "string") {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (splitTbl !== null && !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())) {
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    }

    const centerPt = rec["center"] ?? rec["point"];
    if (centerPt !== undefined) {
      const centerTuple = toTupleArray(centerPt);
      if (centerTuple !== null && centerTuple.length >= 2) {
        rec["centerLat"] ??= centerTuple[0];
        rec["centerLon"] ??= centerTuple[1];
      } else if (isRecord(centerPt)) {
        const cLat = centerPt["lat"] ?? centerPt["latitude"];
        const cLon = centerPt["lon"] ?? centerPt["lng"] ?? centerPt["longitude"];
        if (cLat !== undefined) rec["centerLat"] ??= cLat;
        if (cLon !== undefined) rec["centerLon"] ??= cLon;
      }
    }

    const boundsVal = rec["bounds"] ?? rec["bbox"] ?? rec["boundingBox"];
    if (boundsVal !== undefined) {
      const boundsTuple = toTupleArray(boundsVal);
      if (boundsTuple !== null && boundsTuple.length >= 4) {
        rec["minLat"] ??= boundsTuple[0];
        rec["maxLat"] ??= boundsTuple[1];
        rec["minLon"] ??= boundsTuple[2];
        rec["maxLon"] ??= boundsTuple[3];
      } else if (isRecord(boundsVal)) {
        const bMinLat = boundsVal["minLat"] ?? boundsVal["min_lat"] ?? boundsVal["minLatitude"] ?? boundsVal["min_latitude"] ?? boundsVal["south"];
        const bMaxLat = boundsVal["maxLat"] ?? boundsVal["max_lat"] ?? boundsVal["maxLatitude"] ?? boundsVal["max_latitude"] ?? boundsVal["north"];
        const bMinLon = boundsVal["minLon"] ?? boundsVal["min_lon"] ?? boundsVal["minLng"] ?? boundsVal["min_lng"] ?? boundsVal["minLongitude"] ?? boundsVal["min_longitude"] ?? boundsVal["west"];
        const bMaxLon = boundsVal["maxLon"] ?? boundsVal["max_lon"] ?? boundsVal["maxLng"] ?? boundsVal["max_lng"] ?? boundsVal["maxLongitude"] ?? boundsVal["max_longitude"] ?? boundsVal["east"];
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
        Reflect.deleteProperty(rec, "conditions");
      }
    } else if (rec["whereClause"] !== undefined) {
      if (typeof rec["whereClause"] === "object" && rec["whereClause"] !== null) {
        if (rec["conditions"] === undefined) rec["conditions"] = rec["whereClause"];
        Reflect.deleteProperty(rec, "whereClause");
      } else if (typeof rec["whereClause"] === "string" && rec["conditions"] === undefined) {
        const trimmedWhere = rec["whereClause"].trim();
        if ((trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) || (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))) {
          try {
            const parsed = JSON.parse(trimmedWhere) as unknown;
            if (Array.isArray(parsed) || (typeof parsed === "object" && parsed !== null)) {
              rec["conditions"] = parsed;
              Reflect.deleteProperty(rec, "whereClause");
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
