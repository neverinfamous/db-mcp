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

function isMapLike(v: unknown): v is Iterable<[unknown, unknown]> {
  return v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
}

function toRecordOrNull(v: unknown): Record<string, unknown> | null {
  if (isMapLike(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of v) {
      out[String(k)] = val;
    }
    return out;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isRecord(parsed)) return parsed;
      } catch {
        // leave as null
      }
    }
  }
  return isRecord(v) ? v : null;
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
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parsed as unknown[];
      } catch {
        // fall through
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed.split(",").map((p) => p.trim());
      if (parts.length >= 2 && parts.every((p) => DECIMAL_NUMBER_REGEX.test(p.replace(/^["'`]+|["'`]+$/g, "").trim()))) {
        return parts;
      }
    }
  }
  return null;
}

function isUnsetValue(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === "string") {
    return v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";
  }
  return false;
}

function assignIfUnset(rec: Record<string, unknown>, key: string, val: unknown): void {
  if (isUnsetValue(rec[key]) && val !== undefined && val !== null) {
    rec[key] = val;
  }
}

function unwrapSingleStringTarget(v: unknown): unknown {
  if (Array.isArray(v) && v.length === 1 && typeof v[0] === "string") return v[0];
  if (isSetLike(v)) {
    const arr = Array.from(v);
    if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
  }
  return v;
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
  let rawParams = toRecordOrNull(params) ?? params;
  if (isRecord(rawParams) && isUnsetValue(rawParams["lon1"]) && isUnsetValue(rawParams["lat2"])) {
    const innerRec = toRecordOrNull(rawParams["lat1"]);
    if (innerRec !== null && ("lat1" in innerRec || "lat_1" in innerRec || "latitude1" in innerRec || "point1" in innerRec || "points" in innerRec || "from" in innerRec)) {
      rawParams = { ...rawParams, ...innerRec, lat1: innerRec["lat1"] };
    }
  }
  const aliased = resolveAliases(rawParams, {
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
      const ptRec = toRecordOrNull(pt);
      if (ptRec !== null) {
        const lat = ptRec["lat"] ?? ptRec["latitude"];
        const lon = ptRec["lon"] ?? ptRec["lng"] ?? ptRec["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    if (isUnsetValue(rec["lon1"]) && isUnsetValue(rec["lat2"]) && isUnsetValue(rec["lon2"]) && rec["points"] === undefined) {
      const maybePts = toTupleArray(rec["lat1"]);
      if (maybePts !== null && maybePts.length >= 2) {
        rec["points"] = maybePts;
        Reflect.deleteProperty(rec, "lat1");
      }
    }
    const ptsCollection = toTupleArray(rec["points"] ?? rec["coordinates"] ?? rec["coords"] ?? rec["pair"]);
    if (ptsCollection !== null && ptsCollection.length >= 2) {
      const ep1 = extractPt(ptsCollection[0]);
      const ep2 = extractPt(ptsCollection[1]);
      if (ep1 && ep2) {
        assignIfUnset(rec, "lat1", ep1[0]);
        assignIfUnset(rec, "lon1", ep1[1]);
        assignIfUnset(rec, "lat2", ep2[0]);
        assignIfUnset(rec, "lon2", ep2[1]);
        if (typeof ptsCollection[2] === "string") assignIfUnset(rec, "unit", ptsCollection[2]);
      } else if (ptsCollection.length >= 4) {
        assignIfUnset(rec, "lat1", ptsCollection[0]);
        assignIfUnset(rec, "lon1", ptsCollection[1]);
        assignIfUnset(rec, "lat2", ptsCollection[2]);
        assignIfUnset(rec, "lon2", ptsCollection[3]);
        if (typeof ptsCollection[4] === "string") assignIfUnset(rec, "unit", ptsCollection[4]);
      }
    }
    const p1 = extractPt(
      rec["point1"] ?? rec["point_1"] ?? rec["p1"] ?? rec["p_1"] ?? rec["from"] ?? rec["start"] ?? rec["origin"] ?? rec["source"],
    );
    if (p1) { assignIfUnset(rec, "lat1", p1[0]); assignIfUnset(rec, "lon1", p1[1]); }
    const p2 = extractPt(
      rec["point2"] ?? rec["point_2"] ?? rec["p2"] ?? rec["p_2"] ?? rec["to"] ?? rec["end"] ?? rec["destination"] ?? rec["dest"] ?? rec["target"],
    );
    if (p2) { assignIfUnset(rec, "lat2", p2[0]); assignIfUnset(rec, "lon2", p2[1]); }
    return rec;
  }
  return aliased;
}

/**
 * Normalize parameter aliases for table-based geo tools (nearby, bounding_box, cluster).
 */
export function resolveGeoTableAliases(params: unknown): unknown {
  let rawParams = toRecordOrNull(params) ?? params;
  if (isRecord(rawParams) && isUnsetValue(rawParams["latColumn"])) {
    const innerRec = toRecordOrNull(rawParams["table"]);
    if (innerRec !== null) {
      rawParams = { ...rawParams, ...innerRec, table: innerRec["table"] };
    }
  }
  let aliased = resolveAliases(rawParams, {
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
    if (Array.isArray(rec["table"]) || isSetLike(rec["table"])) {
      const tblArr = Array.from(rec["table"] as Iterable<unknown>);
      if (tblArr.length === 1 && typeof tblArr[0] === "string") {
        rec["table"] = tblArr[0];
      } else if (tblArr.length === 2 && typeof tblArr[0] === "string" && typeof tblArr[1] === "string" && isUnsetValue(rec["schema"])) {
        rec["schema"] = tblArr[0];
        rec["table"] = tblArr[1];
      }
    }
    rec["lonColumn"] = unwrapSingleStringTarget(rec["lonColumn"]);
    const schemaVal = unwrapSingleStringTarget(rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"]);
    applySchemaPrefixToTable(rec, schemaVal);

    if (isSetLike(rec["latColumn"])) {
      rec["latColumn"] = Array.from(rec["latColumn"]);
    }
    if (Array.isArray(rec["latColumn"]) && rec["latColumn"].length === 1 && typeof rec["latColumn"][0] === "string") {
      rec["latColumn"] = rec["latColumn"][0];
    }
    let coordCols =
      rec["coordColumns"] ??
      rec["coordinates"] ??
      rec["coords"] ??
      (Array.isArray(rec["latColumn"]) ||
      (typeof rec["latColumn"] === "string" &&
        isUnsetValue(rec["lonColumn"]) &&
        ((rec["latColumn"].trim().startsWith("[") &&
          rec["latColumn"].trim().endsWith("]")) ||
          (rec["latColumn"].includes(",") &&
            splitQuotedCommaColumns(rec["latColumn"].trim()).length === 2)))
        ? rec["latColumn"]
        : undefined);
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
      if (Array.isArray(rec["latColumn"]) || rec["latColumn"] === rec["coordColumns"] || isUnsetValue(rec["lonColumn"])) {
        rec["latColumn"] = coordCols[0];
      } else {
        assignIfUnset(rec, "latColumn", coordCols[0]);
      }
      assignIfUnset(rec, "lonColumn", coordCols[1]);
    }

    const isColumnName = (v: unknown): boolean =>
      typeof v === "string" && v.trim() !== "" && !DECIMAL_NUMBER_REGEX.test(v.trim());

    for (const k of ["lat", "latitude"]) {
      if (rec[k] !== undefined) {
        if (
          isUnsetValue(rec["latColumn"]) &&
          (isColumnName(rec[k]) || (typeof rec[k] === "string" && (!isUnsetValue(rec["centerLat"]) || isUnsetValue(rec["radius"]))))
        ) {
          rec["latColumn"] = rec[k];
          rec[k] = undefined;
        } else if (isUnsetValue(rec["centerLat"])) {
          rec["centerLat"] = rec[k];
          rec[k] = undefined;
        }
      }
    }
    for (const k of ["lon", "lng", "longitude"]) {
      if (rec[k] !== undefined) {
        if (
          isUnsetValue(rec["lonColumn"]) &&
          (isColumnName(rec[k]) || (typeof rec[k] === "string" && (!isUnsetValue(rec["centerLon"]) || isUnsetValue(rec["radius"]))))
        ) {
          rec["lonColumn"] = rec[k];
          rec[k] = undefined;
        } else if (isUnsetValue(rec["centerLon"])) {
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
    } else if (typeof rec["table"] === "string" && typeof rec["latColumn"] === "string" && isUnsetValue(rec["lonColumn"])) {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (splitTbl !== null && !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())) {
        rec["lonColumn"] = rec["latColumn"];
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    } else if (typeof rec["table"] === "string" && isUnsetValue(rec["latColumn"]) && typeof rec["lonColumn"] === "string") {
      const splitTbl = splitQualifiedColumn(rec["table"]);
      if (splitTbl !== null && !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())) {
        rec["latColumn"] = splitTbl.derivedCol;
        rec["table"] = splitTbl.derivedTable;
      }
    }

    const centerPt = rec["center"] ?? rec["point"];
    if (centerPt !== undefined) {
      const centerTuple = toTupleArray(centerPt);
      const centerRec = toRecordOrNull(centerPt);
      if (centerTuple !== null && centerTuple.length >= 2) {
        assignIfUnset(rec, "centerLat", centerTuple[0]);
        assignIfUnset(rec, "centerLon", centerTuple[1]);
      } else if (centerRec !== null) {
        const cLat = centerRec["lat"] ?? centerRec["latitude"] ?? centerRec["centerLat"] ?? centerRec["center_lat"] ?? centerRec["centerLatitude"] ?? centerRec["center_latitude"];
        const cLon = centerRec["lon"] ?? centerRec["lng"] ?? centerRec["longitude"] ?? centerRec["centerLon"] ?? centerRec["center_lon"] ?? centerRec["centerLng"] ?? centerRec["center_lng"] ?? centerRec["centerLongitude"] ?? centerRec["center_longitude"];
        if (cLat !== undefined) assignIfUnset(rec, "centerLat", cLat);
        if (cLon !== undefined) assignIfUnset(rec, "centerLon", cLon);
      }
    }

    const boundsVal = rec["bounds"] ?? rec["bbox"] ?? rec["boundingBox"];
    if (boundsVal !== undefined) {
      const boundsTuple = toTupleArray(boundsVal);
      const boundsRec = toRecordOrNull(boundsVal);
      const extractCorner = (pt: unknown): [unknown, unknown] | null => {
        const arr = toTupleArray(pt);
        if (arr !== null && arr.length >= 2) return [arr[0], arr[1]];
        const ptRec = toRecordOrNull(pt);
        if (ptRec !== null) {
          const lat = ptRec["lat"] ?? ptRec["latitude"];
          const lon = ptRec["lon"] ?? ptRec["lng"] ?? ptRec["longitude"];
          if (lat !== undefined || lon !== undefined) return [lat, lon];
        }
        return null;
      };
      if (boundsTuple !== null && boundsTuple.length >= 4) {
        assignIfUnset(rec, "minLat", boundsTuple[0]);
        assignIfUnset(rec, "maxLat", boundsTuple[1]);
        assignIfUnset(rec, "minLon", boundsTuple[2]);
        assignIfUnset(rec, "maxLon", boundsTuple[3]);
      } else if (boundsTuple !== null && boundsTuple.length === 2) {
        const c1 = extractCorner(boundsTuple[0]);
        const c2 = extractCorner(boundsTuple[1]);
        if (c1 !== null && c2 !== null) {
          assignIfUnset(rec, "minLat", c1[0]);
          assignIfUnset(rec, "maxLat", c2[0]);
          assignIfUnset(rec, "minLon", c1[1]);
          assignIfUnset(rec, "maxLon", c2[1]);
        }
      } else if (boundsRec !== null) {
        const bMinLat = boundsRec["minLat"] ?? boundsRec["min_lat"] ?? boundsRec["minLatitude"] ?? boundsRec["min_latitude"] ?? boundsRec["south"];
        const bMaxLat = boundsRec["maxLat"] ?? boundsRec["max_lat"] ?? boundsRec["maxLatitude"] ?? boundsRec["max_latitude"] ?? boundsRec["north"];
        const bMinLon = boundsRec["minLon"] ?? boundsRec["min_lon"] ?? boundsRec["minLng"] ?? boundsRec["min_lng"] ?? boundsRec["minLongitude"] ?? boundsRec["min_longitude"] ?? boundsRec["west"];
        const bMaxLon = boundsRec["maxLon"] ?? boundsRec["max_lon"] ?? boundsRec["maxLng"] ?? boundsRec["max_lng"] ?? boundsRec["maxLongitude"] ?? boundsRec["max_longitude"] ?? boundsRec["east"];
        if (bMinLat !== undefined) assignIfUnset(rec, "minLat", bMinLat);
        if (bMaxLat !== undefined) assignIfUnset(rec, "maxLat", bMaxLat);
        if (bMinLon !== undefined) assignIfUnset(rec, "minLon", bMinLon);
        if (bMaxLon !== undefined) assignIfUnset(rec, "maxLon", bMaxLon);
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
