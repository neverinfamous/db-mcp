/**
 * Geospatial Nearby Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_geo_nearby`:
 * rejects non-plain objects and dirty containers, resolves snake_case/center/
 * column/filter aliases, disambiguates `lat`/`lon` column vs center
 * coordinate aliases, normalizes `returnColumns` and `unit`, and gates
 * positional `table.latCol` shifting behind `isCodeMode`.
 */

import { DECIMAL_NUMBER_REGEX } from "../../../utils/type-guards.js";
import {
  type AliasGroup,
  isDisallowedValueObject,
  isUnsetOrBlank,
} from "./core/convenience-preprocess.js";
import {
  INVALID_GEO_TABLE_INPUT,
  assignIfUnset,
  coerceGeoReturnColumns,
  coerceGeoUnit,
  isCleanNumericTypedArray,
  toCleanGeoObjectOrMapRecord,
  toCleanGeoTupleArray,
  unwrapCleanArrayOrSet,
} from "./geo-coercion-helpers.js";
import {
  GEO_LIMIT_ALIAS_GROUP,
  GEO_RETURN_COLUMNS_ALIAS_GROUP,
  SHARED_GEO_TABLE_ALIAS_GROUPS,
  coerceGeoNumericSlots,
  preprocessGeoTableCore,
} from "./geo-table-preprocess.js";

export const ALLOWED_CENTER_KEYS = new Set<string>([
  "lat",
  "latitude",
  "centerLat",
  "center_lat",
  "centerLatitude",
  "center_latitude",
  "lon",
  "lng",
  "longitude",
  "centerLon",
  "center_lon",
  "centerLng",
  "center_lng",
  "centerLongitude",
  "center_longitude",
]);

export const GEO_NEARBY_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...SHARED_GEO_TABLE_ALIAS_GROUPS,
  {
    canonical: "centerLat",
    aliases: ["center_lat", "centerLatitude", "center_latitude"],
  },
  {
    canonical: "centerLon",
    aliases: [
      "center_lon",
      "centerLng",
      "center_lng",
      "centerLongitude",
      "center_longitude",
    ],
  },
  { canonical: "center", aliases: ["point"] },
  {
    canonical: "radius",
    aliases: ["rad", "maxDistance", "max_distance", "distance"],
  },
  { canonical: "unit", aliases: ["units", "distanceUnit", "distance_unit"] },
  GEO_LIMIT_ALIAS_GROUP,
  GEO_RETURN_COLUMNS_ALIAS_GROUP,
];

const unwrapScalarCoordOrCol = (rawVal: unknown): unknown => {
  if (typeof rawVal !== "object" || rawVal === null) {
    return rawVal;
  }
  const arr = unwrapCleanArrayOrSet(rawVal);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== undefined) {
    return arr.length === 1 ? arr[0] : INVALID_GEO_TABLE_INPUT;
  }
  if (isCleanNumericTypedArray(rawVal)) {
    const typed = Array.from(rawVal);
    return typed.length === 1 ? typed[0] : INVALID_GEO_TABLE_INPUT;
  }
  return INVALID_GEO_TABLE_INPUT;
};

const extractCleanCenter = (
  safe: Record<string, unknown>,
  rawCenter: unknown,
): boolean => {
  const tuple = toCleanGeoTupleArray(rawCenter);
  if (typeof tuple === "symbol") {
    return false;
  }
  if (tuple !== null) {
    if (tuple.length !== 2) {
      return false;
    }
    assignIfUnset(safe, "centerLat", tuple[0]);
    assignIfUnset(safe, "centerLon", tuple[1]);
    return true;
  }

  const rec = toCleanGeoObjectOrMapRecord(rawCenter);
  if (typeof rec === "symbol" || rec === null) {
    return false;
  }
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_CENTER_KEYS.has(key)) {
      return false;
    }
  }
  const cLat =
    rec["lat"] ??
    rec["latitude"] ??
    rec["centerLat"] ??
    rec["center_lat"] ??
    rec["centerLatitude"] ??
    rec["center_latitude"];
  const cLon =
    rec["lon"] ??
    rec["lng"] ??
    rec["longitude"] ??
    rec["centerLon"] ??
    rec["center_lon"] ??
    rec["centerLng"] ??
    rec["center_lng"] ??
    rec["centerLongitude"] ??
    rec["center_longitude"];
  if (cLat === undefined && cLon === undefined) {
    return false;
  }
  if (cLat !== undefined) assignIfUnset(safe, "centerLat", cLat);
  if (cLon !== undefined) assignIfUnset(safe, "centerLon", cLon);
  return true;
};

const isColumnNameCandidate = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim() !== "" &&
  !DECIMAL_NUMBER_REGEX.test(v.trim());

const disambiguateLatLonAliases = (safe: Record<string, unknown>): boolean => {
  for (const key of ["lat", "latitude"] as const) {
    if (!(key in safe)) continue;
    const rawVal = safe[key];
    Reflect.deleteProperty(safe, key);
    if (rawVal === null || rawVal === undefined) continue;
    const val = unwrapScalarCoordOrCol(rawVal);
    if (typeof val === "symbol") {
      return false;
    }
    if (
      isUnsetOrBlank(safe["latColumn"]) &&
      (isColumnNameCandidate(val) ||
        (typeof val === "string" &&
          (!isUnsetOrBlank(safe["centerLat"]) || isUnsetOrBlank(safe["radius"]))))
    ) {
      safe["latColumn"] = val;
    } else if (isUnsetOrBlank(safe["centerLat"])) {
      safe["centerLat"] = val;
    }
  }

  for (const key of ["lon", "lng", "longitude"] as const) {
    if (!(key in safe)) continue;
    const rawVal = safe[key];
    Reflect.deleteProperty(safe, key);
    if (rawVal === null || rawVal === undefined) continue;
    const val = unwrapScalarCoordOrCol(rawVal);
    if (typeof val === "symbol") {
      return false;
    }
    if (
      isUnsetOrBlank(safe["lonColumn"]) &&
      (isColumnNameCandidate(val) ||
        (typeof val === "string" &&
          (!isUnsetOrBlank(safe["centerLon"]) || isUnsetOrBlank(safe["radius"]))))
    ) {
      safe["lonColumn"] = val;
    } else if (isUnsetOrBlank(safe["centerLon"])) {
      safe["centerLon"] = val;
    }
  }

  return true;
};

/** Preprocess raw `sqlite_geo_nearby` parameters for `GeoNearbyPostPreprocessSchema`. */
export const preprocessGeoNearbyInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = preprocessGeoTableCore(rawVal, GEO_NEARBY_ALIAS_GROUPS, {
    skipDirectColAliases: true,
    allowTableColShift: isCodeMode,
    beforeInfer: (rec) => {
      if ("center" in rec) {
        const rawCenter = rec["center"];
        Reflect.deleteProperty(rec, "center");
        if (
          rawCenter !== null &&
          rawCenter !== undefined &&
          !extractCleanCenter(rec, rawCenter)
        ) {
          return false;
        }
      }
      return disambiguateLatLonAliases(rec);
    },
  });
  if (typeof safe === "symbol") {
    return safe;
  }

  if (!coerceGeoNumericSlots(safe, ["centerLat", "centerLon", "radius", "limit"])) {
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

  if ("returnColumns" in safe) {
    const rawCols = safe["returnColumns"];
    if (rawCols === null || rawCols === undefined) {
      Reflect.deleteProperty(safe, "returnColumns");
    } else if (isDisallowedValueObject(rawCols)) {
      return INVALID_GEO_TABLE_INPUT;
    } else {
      const coercedCols = coerceGeoReturnColumns(rawCols);
      if (coercedCols === INVALID_GEO_TABLE_INPUT) {
        return INVALID_GEO_TABLE_INPUT;
      }
      safe["returnColumns"] = coercedCols;
    }
  }

  return safe;
};
