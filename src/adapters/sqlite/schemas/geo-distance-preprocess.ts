/**
 * Geospatial Distance Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_geo_distance`:
 * rejects non-plain objects and dirty containers, resolves snake_case/point/
 * tuple/wrapper aliases, coerces numeric strings and distance unit aliases,
 * and cleans consumed aliases for `.strict()` validation.
 */

import {
  DECIMAL_NUMBER_REGEX,
  isRecord,
} from "../../../utils/type-guards.js";
import {
  type AliasGroup,
  extractTopLevelPlainRecord,
  isUnsetOrBlank,
  moveAliasGroupsIntoCanonical,
} from "./core/convenience-preprocess.js";
import {
  INVALID_GEO_TABLE_INPUT,
  assignIfUnset,
  coerceGeoUnit,
  isCleanNumericTypedArray,
  isSetLike,
  toCleanGeoObjectOrMapRecord,
  toCleanGeoTupleArray,
} from "./geo-coercion-helpers.js";
import { coerceGeoNumericSlots } from "./geo-table-preprocess.js";

export const ALLOWED_POINT_KEYS = new Set<string>([
  "lat",
  "latitude",
  "lon",
  "lng",
  "longitude",
]);

export const GEO_DISTANCE_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "lat1", aliases: ["lat_1", "latitude1", "latitude_1"] },
  {
    canonical: "lon1",
    aliases: ["lon_1", "lng1", "lng_1", "longitude1", "longitude_1"],
  },
  { canonical: "lat2", aliases: ["lat_2", "latitude2", "latitude_2"] },
  {
    canonical: "lon2",
    aliases: ["lon_2", "lng2", "lng_2", "longitude2", "longitude_2"],
  },
  { canonical: "unit", aliases: ["units", "distanceUnit", "distance_unit"] },
  { canonical: "points", aliases: ["coordinates", "coords", "pair"] },
  {
    canonical: "point1",
    aliases: ["point_1", "p1", "p_1", "from", "start", "origin", "source"],
  },
  {
    canonical: "point2",
    aliases: [
      "point_2",
      "p2",
      "p_2",
      "to",
      "end",
      "destination",
      "dest",
      "target",
    ],
  },
];

/** Map of all documented `sqlite_geo_distance` alias keys to their canonical key. */
export const GEO_DISTANCE_ALIAS_MAP: Record<string, string> = Object.fromEntries(
  GEO_DISTANCE_ALIAS_GROUPS.flatMap((group) =>
    group.aliases.map((alias) => [alias, group.canonical] as const),
  ),
);

const isScalarCoord = (val: unknown): boolean =>
  typeof val === "number" || typeof val === "bigint" || typeof val === "string";

const extractCleanPoint = (
  rawPt: unknown,
): [unknown, unknown] | symbol => {
  const tuple = toCleanGeoTupleArray(rawPt);
  if (typeof tuple === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (tuple !== null) {
    return tuple.length === 2 &&
      isScalarCoord(tuple[0]) &&
      isScalarCoord(tuple[1])
      ? [tuple[0], tuple[1]]
      : INVALID_GEO_TABLE_INPUT;
  }

  const rec = toCleanGeoObjectOrMapRecord(rawPt);
  if (typeof rec === "symbol" || rec === null) {
    return INVALID_GEO_TABLE_INPUT;
  }
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_POINT_KEYS.has(key)) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }
  const lat = rec["lat"] ?? rec["latitude"];
  const lon = rec["lon"] ?? rec["lng"] ?? rec["longitude"];
  return lat !== undefined && lon !== undefined
    ? [lat, lon]
    : INVALID_GEO_TABLE_INPUT;
};

const applyPointsCollection = (
  safe: Record<string, unknown>,
  rawPoints: unknown,
): boolean => {
  const pts = toCleanGeoTupleArray(rawPoints);
  if (typeof pts === "symbol" || pts === null || pts.length < 2) {
    return false;
  }
  if (isScalarCoord(pts[0]) && isScalarCoord(pts[1])) {
    if (
      pts.length < 4 ||
      pts.length > 5 ||
      !isScalarCoord(pts[2]) ||
      !isScalarCoord(pts[3]) ||
      (pts.length === 5 &&
        pts[4] !== undefined &&
        pts[4] !== null &&
        typeof pts[4] !== "string")
    ) {
      return false;
    }
    assignIfUnset(safe, "lat1", pts[0]);
    assignIfUnset(safe, "lon1", pts[1]);
    assignIfUnset(safe, "lat2", pts[2]);
    assignIfUnset(safe, "lon2", pts[3]);
    if (typeof pts[4] === "string") {
      assignIfUnset(safe, "unit", pts[4]);
    }
    return true;
  }

  if (
    pts.length > 3 ||
    (pts.length === 3 &&
      pts[2] !== undefined &&
      pts[2] !== null &&
      typeof pts[2] !== "string")
  ) {
    return false;
  }
  const ep1 = extractCleanPoint(pts[0]);
  const ep2 = extractCleanPoint(pts[1]);
  if (typeof ep1 === "symbol" || typeof ep2 === "symbol") {
    return false;
  }
  assignIfUnset(safe, "lat1", ep1[0]);
  assignIfUnset(safe, "lon1", ep1[1]);
  assignIfUnset(safe, "lat2", ep2[0]);
  assignIfUnset(safe, "lon2", ep2[1]);
  if (typeof pts[2] === "string") {
    assignIfUnset(safe, "unit", pts[2]);
  }
  return true;
};

const applyCodeModeDistanceUnwrap = (
  safe: Record<string, unknown>,
): boolean => {
  if (!isUnsetOrBlank(safe["lon1"]) || !isUnsetOrBlank(safe["lat2"])) {
    return true;
  }
  const rawLat1 = safe["lat1"];
  if (rawLat1 === undefined || rawLat1 === null) {
    return true;
  }
  if (
    typeof rawLat1 === "object" &&
    !Array.isArray(rawLat1) &&
    !isSetLike(rawLat1) &&
    !isCleanNumericTypedArray(rawLat1)
  ) {
    const innerRec = extractTopLevelPlainRecord(rawLat1);
    if (typeof innerRec === "symbol") {
      return false;
    }
    if (
      "lat1" in innerRec ||
      "lat_1" in innerRec ||
      "latitude1" in innerRec ||
      "point1" in innerRec ||
      "points" in innerRec ||
      "from" in innerRec
    ) {
      for (const [k, v] of Object.entries(innerRec)) {
        if (k !== "lat1" && k !== "__proto__") {
          Object.defineProperty(safe, k, {
            value: v,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
      if ("lat1" in innerRec) {
        safe["lat1"] = innerRec["lat1"];
      } else {
        Reflect.deleteProperty(safe, "lat1");
      }
    }
    return true;
  }

  if (isUnsetOrBlank(safe["lon2"]) && safe["points"] === undefined) {
    const maybeTuple = toCleanGeoTupleArray(rawLat1);
    if (typeof maybeTuple === "symbol") {
      return false;
    }
    if (
      maybeTuple !== null &&
      maybeTuple.length >= 2 &&
      (!isRecord(rawLat1) || Array.isArray(rawLat1))
    ) {
      if (
        typeof rawLat1 !== "string" ||
        !DECIMAL_NUMBER_REGEX.test(
          rawLat1.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
        )
      ) {
        safe["points"] = maybeTuple;
        Reflect.deleteProperty(safe, "lat1");
      }
    }
  }
  return true;
};

/** Preprocess raw `sqlite_geo_distance` parameters for `GeoDistancePostPreprocessSchema`. */
export const preprocessGeoDistanceInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  if (isCodeMode && !applyCodeModeDistanceUnwrap(safe)) {
    return INVALID_GEO_TABLE_INPUT;
  }

  moveAliasGroupsIntoCanonical(safe, GEO_DISTANCE_ALIAS_GROUPS);

  if ("points" in safe) {
    const rawPoints = safe["points"];
    Reflect.deleteProperty(safe, "points");
    if (
      rawPoints !== null &&
      rawPoints !== undefined &&
      !applyPointsCollection(safe, rawPoints)
    ) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }

  for (const [ptKey, latKey, lonKey] of [
    ["point1", "lat1", "lon1"],
    ["point2", "lat2", "lon2"],
  ] as const) {
    if (!(ptKey in safe)) continue;
    const rawPt = safe[ptKey];
    Reflect.deleteProperty(safe, ptKey);
    if (rawPt !== null && rawPt !== undefined) {
      const pt = extractCleanPoint(rawPt);
      if (typeof pt === "symbol") {
        return INVALID_GEO_TABLE_INPUT;
      }
      assignIfUnset(safe, latKey, pt[0]);
      assignIfUnset(safe, lonKey, pt[1]);
    }
  }

  if (!coerceGeoNumericSlots(safe, ["lat1", "lon1", "lat2", "lon2"])) {
    return INVALID_GEO_TABLE_INPUT;
  }

  if ("unit" in safe) {
    const rawUnit = safe["unit"];
    if (rawUnit === null || rawUnit === undefined) {
      Reflect.deleteProperty(safe, "unit");
    } else {
      const coercedUnit = coerceGeoUnit(rawUnit, false);
      if (typeof coercedUnit === "symbol") {
        return INVALID_GEO_TABLE_INPUT;
      }
      safe["unit"] = coercedUnit;
    }
  }

  return safe;
};
