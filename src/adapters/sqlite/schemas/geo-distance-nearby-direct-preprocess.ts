/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_geo_distance` and `sqlite_geo_nearby`.
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, dirty containers (`Set`/`Map`/`TypedArray`/dirty arrays),
 * Symbols, own `__proto__`, blank canonical overrides, numeric-string/unit-synonym/CSV
 * coercions, nested `{ table: { ... } }` wrappers, omitted-`table` inference, and
 * swapped `(table, schema)` heuristics, while resolving documented aliases literally.
 */

import { isRecord } from "../../../utils/type-guards.js";
import {
  FILTER_DIRECT_KEYS,
  SCHEMA_ALIAS_ONLY,
  SCHEMA_DIRECT_KEYS,
  TABLE_ALIAS_ONLY,
  normalizeDirectFilterSlots,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./core/convenience-direct-preprocess.js";
import {
  foldDirectSchemaIntoTable,
  prepareCleanDirectRecord,
} from "./core/truncate-date-add-direct-preprocess.js";
import { INVALID_GEO_TABLE_INPUT } from "./geo-coercion-helpers.js";
import {
  ALLOWED_POINT_KEYS,
  GEO_DISTANCE_ALIAS_GROUPS,
  GEO_DISTANCE_ALIAS_MAP,
} from "./geo-distance-preprocess.js";
import {
  ALLOWED_CENTER_KEYS,
  GEO_NEARBY_ALIAS_GROUPS,
} from "./geo-nearby-preprocess.js";

const GEO_DISTANCE_DIRECT_KEYS: readonly string[] =
  GEO_DISTANCE_ALIAS_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]);

export const GEO_NEARBY_TABLE_ALIASES = [...TABLE_ALIAS_ONLY, "rel", "relation"] as const;

export const GEO_NEARBY_LAT_COL_ALIASES = [
  "lat_column",
  "latCol",
  "lat_col",
  "latitudeColumn",
  "latitude_column",
] as const;

export const GEO_NEARBY_LON_COL_ALIASES = [
  "lon_column",
  "lonCol",
  "lon_col",
  "lngCol",
  "lng_col",
  "lngColumn",
  "lng_column",
  "longitudeColumn",
  "longitude_column",
] as const;

const GEO_NEARBY_DIRECT_ALIAS_MAP: Record<string, string> = Object.fromEntries(
  GEO_NEARBY_ALIAS_GROUPS.flatMap((group) =>
    group.aliases.map((alias) => [alias, group.canonical] as const),
  ),
);

const GEO_NEARBY_DIRECT_KEYS: readonly string[] = [
  ...GEO_NEARBY_ALIAS_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]),
  ...SCHEMA_DIRECT_KEYS,
  "lat",
  "latitude",
  "lon",
  "lng",
  "longitude",
  ...FILTER_DIRECT_KEYS,
];

const POINT_LAT_KEYS = ["lat", "latitude"] as const;
const POINT_LON_KEYS = ["lon", "lng", "longitude"] as const;

const CENTER_LAT_KEYS = [
  "lat",
  "latitude",
  "centerLat",
  "center_lat",
  "centerLatitude",
  "center_latitude",
] as const;

const CENTER_LON_KEYS = [
  "lon",
  "lng",
  "longitude",
  "centerLon",
  "center_lon",
  "centerLng",
  "center_lng",
  "centerLongitude",
  "center_longitude",
] as const;

export const isFiniteNumber = (val: unknown): val is number =>
  typeof val === "number" && Number.isFinite(val);

export const normalizeNegZero = (n: number): number => (Object.is(n, -0) ? 0 : n);

export const normalizeNumericSlots = (
  target: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const key of keys) {
    const val = target[key];
    if (typeof val === "number" && Object.is(val, -0)) {
      target[key] = 0;
    }
  }
};

export const assignDirectSlot = (
  target: Record<string, unknown>,
  key: string,
  val: unknown,
): boolean => {
  const current = target[key];
  if (current === undefined) {
    target[key] = val;
    return true;
  }
  return Object.is(current, val);
};

export const extractNumericAxis = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): { ok: true; value?: number } | { ok: false } => {
  let found: number | undefined;
  for (const key of keys) {
    if (!(key in rec)) continue;
    const raw = rec[key];
    if (raw === undefined) continue;
    if (!isFiniteNumber(raw)) {
      return { ok: false };
    }
    const normalized = normalizeNegZero(raw);
    if (found !== undefined && !Object.is(found, normalized)) {
      return { ok: false };
    }
    found = normalized;
  }
  return found !== undefined ? { ok: true, value: found } : { ok: true };
};

export const extractDirectPoint = (rawPt: unknown): [number, number] | null => {
  if (Array.isArray(rawPt)) {
    if (
      rawPt.length === 2 &&
      isFiniteNumber(rawPt[0]) &&
      isFiniteNumber(rawPt[1])
    ) {
      return [normalizeNegZero(rawPt[0]), normalizeNegZero(rawPt[1])];
    }
    return null;
  }
  if (!isRecord(rawPt)) {
    return null;
  }
  for (const key of Object.keys(rawPt)) {
    if (!ALLOWED_POINT_KEYS.has(key)) {
      return null;
    }
  }
  const latRes = extractNumericAxis(rawPt, POINT_LAT_KEYS);
  const lonRes = extractNumericAxis(rawPt, POINT_LON_KEYS);
  if (!latRes.ok || !lonRes.ok || latRes.value === undefined || lonRes.value === undefined) {
    return null;
  }
  return [latRes.value, lonRes.value];
};

const extractDirectCenter = (
  rawCenter: unknown,
): { lat?: number; lon?: number } | null => {
  if (Array.isArray(rawCenter)) {
    if (
      rawCenter.length === 2 &&
      isFiniteNumber(rawCenter[0]) &&
      isFiniteNumber(rawCenter[1])
    ) {
      return {
        lat: normalizeNegZero(rawCenter[0]),
        lon: normalizeNegZero(rawCenter[1]),
      };
    }
    return null;
  }
  if (!isRecord(rawCenter)) {
    return null;
  }
  for (const key of Object.keys(rawCenter)) {
    if (!ALLOWED_CENTER_KEYS.has(key)) {
      return null;
    }
  }
  const latRes = extractNumericAxis(rawCenter, CENTER_LAT_KEYS);
  const lonRes = extractNumericAxis(rawCenter, CENTER_LON_KEYS);
  if (!latRes.ok || !lonRes.ok) {
    return null;
  }
  if (latRes.value === undefined && lonRes.value === undefined) {
    return null;
  }
  const out: { lat?: number; lon?: number } = {};
  if (latRes.value !== undefined) out.lat = latRes.value;
  if (lonRes.value !== undefined) out.lon = lonRes.value;
  return out;
};

export const stripGeoTableBlankAliases = (
  target: Record<string, unknown>,
  latAliases: readonly string[],
  lonAliases: readonly string[],
): void => {
  stripBlankAliasesWhenCanonicalPopulated(
    target,
    "table",
    GEO_NEARBY_TABLE_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(target, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(target, "latColumn", latAliases);
  stripBlankAliasesWhenCanonicalPopulated(target, "lonColumn", lonAliases);
  stripBlankAliasesWhenCanonicalPopulated(target, "whereClause", [
    "where_clause",
  ]);
};

export const resolveDirectCoordColumns = (
  resolved: Record<string, unknown>,
): boolean => {
  if (!("coordColumns" in resolved)) {
    return true;
  }
  const rawCoords = resolved["coordColumns"];
  Reflect.deleteProperty(resolved, "coordColumns");
  return (
    Array.isArray(rawCoords) &&
    rawCoords.length === 2 &&
    typeof rawCoords[0] === "string" &&
    typeof rawCoords[1] === "string" &&
    assignDirectSlot(resolved, "latColumn", rawCoords[0]) &&
    assignDirectSlot(resolved, "lonColumn", rawCoords[1])
  );
};

const stripNearbyBlankAliases = (target: Record<string, unknown>): void => {
  stripGeoTableBlankAliases(
    target,
    GEO_NEARBY_LAT_COL_ALIASES,
    GEO_NEARBY_LON_COL_ALIASES,
  );
};

const resolveDirectNearbyLatLonSlots = (
  resolved: Record<string, unknown>,
): boolean => {
  for (const key of ["lat", "latitude"] as const) {
    if (!(key in resolved)) continue;
    const val = resolved[key];
    Reflect.deleteProperty(resolved, key);
    if (typeof val === "number") {
      if (
        !Number.isFinite(val) ||
        !assignDirectSlot(resolved, "centerLat", normalizeNegZero(val))
      ) {
        return false;
      }
    } else if (typeof val === "string") {
      if (!assignDirectSlot(resolved, "latColumn", val)) {
        return false;
      }
    } else {
      return false;
    }
  }

  for (const key of ["lon", "lng", "longitude"] as const) {
    if (!(key in resolved)) continue;
    const val = resolved[key];
    Reflect.deleteProperty(resolved, key);
    if (typeof val === "number") {
      if (
        !Number.isFinite(val) ||
        !assignDirectSlot(resolved, "centerLon", normalizeNegZero(val))
      ) {
        return false;
      }
    } else if (typeof val === "string") {
      if (!assignDirectSlot(resolved, "lonColumn", val)) {
        return false;
      }
    } else {
      return false;
    }
  }

  return true;
};

/** Direct MCP preprocessor for `sqlite_geo_distance`. */
export const preprocessGeoDistanceDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, GEO_DISTANCE_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    GEO_DISTANCE_ALIAS_MAP,
  );

  if ("points" in resolved) {
    const rawPoints = resolved["points"];
    Reflect.deleteProperty(resolved, "points");
    if (!Array.isArray(rawPoints)) {
      return INVALID_GEO_TABLE_INPUT;
    }
    if (
      rawPoints.length === 4 &&
      isFiniteNumber(rawPoints[0]) &&
      isFiniteNumber(rawPoints[1]) &&
      isFiniteNumber(rawPoints[2]) &&
      isFiniteNumber(rawPoints[3])
    ) {
      if (
        !assignDirectSlot(resolved, "lat1", normalizeNegZero(rawPoints[0])) ||
        !assignDirectSlot(resolved, "lon1", normalizeNegZero(rawPoints[1])) ||
        !assignDirectSlot(resolved, "lat2", normalizeNegZero(rawPoints[2])) ||
        !assignDirectSlot(resolved, "lon2", normalizeNegZero(rawPoints[3]))
      ) {
        return INVALID_GEO_TABLE_INPUT;
      }
    } else if (rawPoints.length === 2) {
      const ep1 = extractDirectPoint(rawPoints[0]);
      const ep2 = extractDirectPoint(rawPoints[1]);
      if (
        ep1 === null ||
        ep2 === null ||
        !assignDirectSlot(resolved, "lat1", ep1[0]) ||
        !assignDirectSlot(resolved, "lon1", ep1[1]) ||
        !assignDirectSlot(resolved, "lat2", ep2[0]) ||
        !assignDirectSlot(resolved, "lon2", ep2[1])
      ) {
        return INVALID_GEO_TABLE_INPUT;
      }
    } else {
      return INVALID_GEO_TABLE_INPUT;
    }
  }

  for (const [ptKey, latKey, lonKey] of [
    ["point1", "lat1", "lon1"],
    ["point2", "lat2", "lon2"],
  ] as const) {
    if (!(ptKey in resolved)) continue;
    const rawPt = resolved[ptKey];
    Reflect.deleteProperty(resolved, ptKey);
    const pt = extractDirectPoint(rawPt);
    if (
      pt === null ||
      !assignDirectSlot(resolved, latKey, pt[0]) ||
      !assignDirectSlot(resolved, lonKey, pt[1])
    ) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }

  normalizeNumericSlots(resolved, ["lat1", "lon1", "lat2", "lon2"]);
  return resolved;
};

/** Direct MCP preprocessor for `sqlite_geo_nearby`. */
export const preprocessGeoNearbyDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, GEO_NEARBY_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  stripNearbyBlankAliases(cleaned);
  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    GEO_NEARBY_DIRECT_ALIAS_MAP,
  );
  stripNearbyBlankAliases(resolved);

  if ("center" in resolved) {
    const rawCenter = resolved["center"];
    Reflect.deleteProperty(resolved, "center");
    const center = extractDirectCenter(rawCenter);
    if (
      center === null ||
      (center.lat !== undefined &&
        !assignDirectSlot(resolved, "centerLat", center.lat)) ||
      (center.lon !== undefined &&
        !assignDirectSlot(resolved, "centerLon", center.lon))
    ) {
      return INVALID_GEO_TABLE_INPUT;
    }
  }

  if (!resolveDirectCoordColumns(resolved)) {
    return INVALID_GEO_TABLE_INPUT;
  }

  if (!resolveDirectNearbyLatLonSlots(resolved)) {
    return INVALID_GEO_TABLE_INPUT;
  }

  normalizeNumericSlots(resolved, ["centerLat", "centerLon", "radius", "limit"]);
  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);

  return resolved;
};
