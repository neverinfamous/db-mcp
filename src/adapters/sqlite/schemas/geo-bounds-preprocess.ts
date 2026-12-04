/**
 * Geospatial Bounding Box `bounds` / `bbox` Extraction Helpers
 *
 * Extracts `minLat`, `maxLat`, `minLon`, `maxLon` from 4-tuples, 2-corner
 * tuples, plain objects, Map instances, JSON strings, or numeric CSV strings,
 * while rejecting dirty containers and unknown keys.
 */

import {
  type AliasGroup,
  moveAliasGroupsIntoCanonical,
} from "./core/convenience-preprocess.js";
import {
  INVALID_GEO_TABLE_INPUT,
  toCleanGeoObjectOrMapRecord,
  toCleanGeoTupleArray,
} from "./geo-coercion-helpers.js";

/** Canonical and alias keys accepted inside `bounds` / `bbox` objects and at top level. */
export const BOUNDS_ALIAS_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "minLat",
    aliases: ["min_lat", "minLatitude", "min_latitude", "south"],
  },
  {
    canonical: "maxLat",
    aliases: ["max_lat", "maxLatitude", "max_latitude", "north"],
  },
  {
    canonical: "minLon",
    aliases: [
      "min_lon",
      "minLng",
      "min_lng",
      "minLongitude",
      "min_longitude",
      "west",
    ],
  },
  {
    canonical: "maxLon",
    aliases: [
      "max_lon",
      "maxLng",
      "max_lng",
      "maxLongitude",
      "max_longitude",
      "east",
    ],
  },
];

const ALLOWED_BOUNDS_KEYS = new Set<string>(
  BOUNDS_ALIAS_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]),
);

const ALLOWED_CORNER_KEYS = new Set<string>([
  "lat",
  "latitude",
  "lon",
  "lng",
  "longitude",
]);

const extractCleanCorner = (
  pt: unknown,
): [unknown, unknown] | symbol => {
  const arr = toCleanGeoTupleArray(pt);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== null) {
    return arr.length === 2 ? [arr[0], arr[1]] : INVALID_GEO_TABLE_INPUT;
  }
  const rec = toCleanGeoObjectOrMapRecord(pt);
  if (typeof rec === "symbol" || rec === null) {
    return INVALID_GEO_TABLE_INPUT;
  }
  for (const k of Object.keys(rec)) {
    if (!ALLOWED_CORNER_KEYS.has(k)) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }
  const lat = rec["lat"] ?? rec["latitude"];
  const lon = rec["lon"] ?? rec["lng"] ?? rec["longitude"];
  return lat !== undefined && lon !== undefined
    ? [lat, lon]
    : INVALID_GEO_TABLE_INPUT;
};

/** Extract bounds from 4-tuple, 2-corner tuple, plain object, Map, JSON, or numeric CSV. */
export const extractCleanBounds = (
  rawBounds: unknown,
): Record<string, unknown> | symbol => {
  const tuple = toCleanGeoTupleArray(rawBounds);
  if (typeof tuple === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (tuple !== null) {
    if (tuple.length === 4) {
      return {
        minLat: tuple[0],
        maxLat: tuple[1],
        minLon: tuple[2],
        maxLon: tuple[3],
      };
    }
    if (tuple.length === 2) {
      const c1 = extractCleanCorner(tuple[0]);
      const c2 = extractCleanCorner(tuple[1]);
      if (typeof c1 === "symbol" || typeof c2 === "symbol") {
        return INVALID_GEO_TABLE_INPUT;
      }
      return {
        minLat: c1[0],
        maxLat: c2[0],
        minLon: c1[1],
        maxLon: c2[1],
      };
    }
    return INVALID_GEO_TABLE_INPUT;
  }

  const boundsRec = toCleanGeoObjectOrMapRecord(rawBounds);
  if (typeof boundsRec === "symbol" || boundsRec === null) {
    return INVALID_GEO_TABLE_INPUT;
  }
  for (const k of Object.keys(boundsRec)) {
    if (!ALLOWED_BOUNDS_KEYS.has(k)) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }
  moveAliasGroupsIntoCanonical(boundsRec, BOUNDS_ALIAS_GROUPS);
  return boundsRec;
};
