/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_geo_bounding_box`
 * and `sqlite_geo_cluster`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, dirty containers (`Set`/`Map`/`TypedArray`/dirty arrays),
 * Symbols, own `__proto__`, blank canonical overrides, numeric-string/CSV/JSON
 * coercions, nested `{ table: { ... } }` wrappers, omitted-`table` inference, and
 * swapped `(table, schema)` heuristics, while resolving documented aliases literally.
 */

import { isRecord } from "../../../utils/type-guards.js";
import {
  FILTER_DIRECT_KEYS,
  normalizeDirectFilterSlots,
  resolveDocumentedAliasesMoved,
} from "./core/convenience-direct-preprocess.js";
import {
  foldDirectSchemaIntoTable,
  prepareCleanDirectRecord,
} from "./core/truncate-date-add-direct-preprocess.js";
import type { AliasGroup } from "./core/convenience-preprocess.js";
import { BOUNDS_ALIAS_GROUPS } from "./geo-bounds-preprocess.js";
import { INVALID_GEO_TABLE_INPUT } from "./geo-coercion-helpers.js";
import {
  GEO_NEARBY_LAT_COL_ALIASES,
  GEO_NEARBY_LON_COL_ALIASES,
  assignDirectSlot,
  extractDirectPoint,
  extractNumericAxis,
  isFiniteNumber,
  normalizeNegZero,
  normalizeNumericSlots,
  resolveDirectCoordColumns,
  stripGeoTableBlankAliases,
} from "./geo-distance-nearby-direct-preprocess.js";
import {
  GEO_BOUNDING_BOX_ALIAS_GROUPS,
  GEO_CLUSTER_ALIAS_GROUPS,
} from "./geo-table-preprocess.js";

const GEO_REGIONS_LAT_COL_ALIASES = [
  ...GEO_NEARBY_LAT_COL_ALIASES,
  "lat",
  "latitude",
] as const;

const GEO_REGIONS_LON_COL_ALIASES = [
  ...GEO_NEARBY_LON_COL_ALIASES,
  "lon",
  "lng",
  "longitude",
] as const;

const GEO_REGIONS_COORD_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "latColumn", aliases: ["lat", "latitude"] },
  { canonical: "lonColumn", aliases: ["lon", "lng", "longitude"] },
];

const buildDirectAliasMap = (
  groups: readonly AliasGroup[],
): Record<string, string> =>
  Object.fromEntries(
    groups.flatMap((group) =>
      group.aliases.map((alias) => [alias, group.canonical] as const),
    ),
  );

const buildDirectKeys = (groups: readonly AliasGroup[]): readonly string[] => [
  ...groups.flatMap((g) => [g.canonical, ...g.aliases]),
  ...FILTER_DIRECT_KEYS,
];

const GEO_BOUNDING_BOX_DIRECT_GROUPS: readonly AliasGroup[] = [
  ...GEO_BOUNDING_BOX_ALIAS_GROUPS,
  ...GEO_REGIONS_COORD_ALIAS_GROUPS,
];

const GEO_CLUSTER_DIRECT_GROUPS: readonly AliasGroup[] = [
  ...GEO_CLUSTER_ALIAS_GROUPS,
  ...GEO_REGIONS_COORD_ALIAS_GROUPS,
];

const GEO_BOUNDING_BOX_DIRECT_ALIAS_MAP = buildDirectAliasMap(
  GEO_BOUNDING_BOX_DIRECT_GROUPS,
);

const GEO_CLUSTER_DIRECT_ALIAS_MAP = buildDirectAliasMap(
  GEO_CLUSTER_DIRECT_GROUPS,
);

const GEO_BOUNDING_BOX_DIRECT_KEYS = buildDirectKeys(
  GEO_BOUNDING_BOX_DIRECT_GROUPS,
);

const GEO_CLUSTER_DIRECT_KEYS = buildDirectKeys(GEO_CLUSTER_DIRECT_GROUPS);

const ALLOWED_DIRECT_BOUNDS_KEYS = new Set<string>(
  BOUNDS_ALIAS_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]),
);

const getBoundsKeys = (
  canonical: "minLat" | "maxLat" | "minLon" | "maxLon",
): readonly string[] => {
  const group = BOUNDS_ALIAS_GROUPS.find((g) => g.canonical === canonical);
  return group !== undefined ? [group.canonical, ...group.aliases] : [canonical];
};

const BOUNDS_AXIS_KEYS: readonly {
  canonical: "minLat" | "maxLat" | "minLon" | "maxLon";
  keys: readonly string[];
}[] = [
  { canonical: "minLat", keys: getBoundsKeys("minLat") },
  { canonical: "maxLat", keys: getBoundsKeys("maxLat") },
  { canonical: "minLon", keys: getBoundsKeys("minLon") },
  { canonical: "maxLon", keys: getBoundsKeys("maxLon") },
];

interface DirectBoundsResult {
  minLat?: number;
  maxLat?: number;
  minLon?: number;
  maxLon?: number;
}

const extractDirectBounds = (
  rawBounds: unknown,
): DirectBoundsResult | null => {
  if (Array.isArray(rawBounds)) {
    if (
      rawBounds.length === 4 &&
      isFiniteNumber(rawBounds[0]) &&
      isFiniteNumber(rawBounds[1]) &&
      isFiniteNumber(rawBounds[2]) &&
      isFiniteNumber(rawBounds[3])
    ) {
      return {
        minLat: normalizeNegZero(rawBounds[0]),
        maxLat: normalizeNegZero(rawBounds[1]),
        minLon: normalizeNegZero(rawBounds[2]),
        maxLon: normalizeNegZero(rawBounds[3]),
      };
    }
    if (rawBounds.length === 2) {
      const c1 = extractDirectPoint(rawBounds[0]);
      const c2 = extractDirectPoint(rawBounds[1]);
      if (c1 === null || c2 === null) {
        return null;
      }
      return {
        minLat: c1[0],
        maxLat: c2[0],
        minLon: c1[1],
        maxLon: c2[1],
      };
    }
    return null;
  }

  if (!isRecord(rawBounds)) {
    return null;
  }

  for (const key of Object.keys(rawBounds)) {
    if (!ALLOWED_DIRECT_BOUNDS_KEYS.has(key)) {
      return null;
    }
  }

  const out: DirectBoundsResult = {};
  let hasAny = false;
  for (const axis of BOUNDS_AXIS_KEYS) {
    const res = extractNumericAxis(rawBounds, axis.keys);
    if (!res.ok) {
      return null;
    }
    if (res.value !== undefined) {
      out[axis.canonical] = res.value;
      hasAny = true;
    }
  }

  return hasAny ? out : null;
};

const preprocessDirectGeoRegionBase = (
  rawVal: unknown,
  directKeys: readonly string[],
  aliasMap: Record<string, string>,
): Record<string, unknown> | symbol => {
  const cleaned = prepareCleanDirectRecord(rawVal, directKeys);
  if (typeof cleaned === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  stripGeoTableBlankAliases(
    cleaned,
    GEO_REGIONS_LAT_COL_ALIASES,
    GEO_REGIONS_LON_COL_ALIASES,
  );
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
  stripGeoTableBlankAliases(
    resolved,
    GEO_REGIONS_LAT_COL_ALIASES,
    GEO_REGIONS_LON_COL_ALIASES,
  );

  if (!resolveDirectCoordColumns(resolved)) {
    return INVALID_GEO_TABLE_INPUT;
  }

  return resolved;
};

/** Direct MCP preprocessor for `sqlite_geo_bounding_box`. */
export const preprocessGeoBoundingBoxDirectInput = (
  rawVal: unknown,
): unknown => {
  const resolved = preprocessDirectGeoRegionBase(
    rawVal,
    GEO_BOUNDING_BOX_DIRECT_KEYS,
    GEO_BOUNDING_BOX_DIRECT_ALIAS_MAP,
  );
  if (typeof resolved === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  normalizeNumericSlots(resolved, [
    "minLat",
    "maxLat",
    "minLon",
    "maxLon",
    "limit",
  ]);

  if ("bounds" in resolved) {
    const rawBounds = resolved["bounds"];
    Reflect.deleteProperty(resolved, "bounds");
    const extracted = extractDirectBounds(rawBounds);
    if (extracted === null) {
      return INVALID_GEO_TABLE_INPUT;
    }
    for (const [key, val] of Object.entries(extracted)) {
      if (val !== undefined && !assignDirectSlot(resolved, key, val)) {
        return INVALID_GEO_TABLE_INPUT;
      }
    }
  }

  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);

  return resolved;
};

/** Direct MCP preprocessor for `sqlite_geo_cluster`. */
export const preprocessGeoClusterDirectInput = (rawVal: unknown): unknown => {
  const resolved = preprocessDirectGeoRegionBase(
    rawVal,
    GEO_CLUSTER_DIRECT_KEYS,
    GEO_CLUSTER_DIRECT_ALIAS_MAP,
  );
  if (typeof resolved === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  normalizeNumericSlots(resolved, ["gridSize", "limit"]);
  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);

  return resolved;
};
