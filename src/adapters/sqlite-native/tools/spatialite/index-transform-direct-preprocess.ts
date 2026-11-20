/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_spatialite_index` and `sqlite_spatialite_transform`.
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain zero-arg objects only, strips `null`/`undefined` optional
 * documented fields, rejects non-plain objects, containers (`Set`/`Map`/arrays/
 * TypedArrays), `BigInt`, `Symbol` keys, own `__proto__`/`constructor`/`prototype`,
 * blank canonical overrides, and string/container coercions while resolving
 * documented registration aliases literally.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  extractSafeDirectSpatialRecord,
  FORBIDDEN_SPATIAL_OWN_KEYS,
  INVALID_SPATIAL_DIRECT_INPUT,
  omitNullishDocumentedKeys,
  resolveDirectAliasGroup,
  SCHEMA_ALIASES,
} from "./query-analysis-direct-preprocess.js";

export const INDEX_TABLE_ALIASES = [
  "table",
  "tbl",
  "sourceTable",
  "name",
  "table_name",
  "source_table",
] as const;

export const INDEX_GEOM_COL_ALIASES = [
  "geomColumn",
  "column",
  "col",
  "geom",
  "geometry",
  "columnName",
  "colName",
  "geometry_column",
  "geom_column",
  "column_name",
] as const;

export const INDEX_ACTION_ALIASES = [
  "operation",
  "op",
  "act",
  "mode",
  "type",
] as const;

export const TRANSFORM_OP_ALIASES = ["op", "type", "action", "mode"] as const;

export const TRANSFORM_GEOM1_ALIASES = [
  "geometry",
  "geom",
  "geom1",
  "wkt",
  "wkt1",
  "geojson",
  "geojson1",
  "geometry_1",
  "wkt_1",
  "geojson_1",
] as const;

export const TRANSFORM_GEOM2_ALIASES = [
  "geom2",
  "wkt2",
  "geojson2",
  "other",
  "target",
  "otherGeometry",
  "targetGeometry",
  "geometry_2",
  "wkt_2",
  "geojson_2",
  "other_geometry",
  "target_geometry",
] as const;

export const TRANSFORM_DISTANCE_ALIASES = ["radius", "width", "tolerance"] as const;
export const TRANSFORM_SRID_ALIASES = ["epsg", "crs", "srs"] as const;
export const TRANSFORM_SIMPLIFY_ALIASES = ["simplify", "simplify_tolerance"] as const;

const SPATIAL_INDEX_STRING_KEYS: readonly string[] = [
  "tableName",
  ...INDEX_TABLE_ALIASES,
  "geometryColumn",
  ...INDEX_GEOM_COL_ALIASES,
  "action",
  ...INDEX_ACTION_ALIASES,
  "schema",
  ...SCHEMA_ALIASES,
];

const TRANSFORM_STRING_KEYS: readonly string[] = [
  "operation",
  ...TRANSFORM_OP_ALIASES,
];

const TRANSFORM_GEOM_KEYS: readonly string[] = [
  "geometry1",
  ...TRANSFORM_GEOM1_ALIASES,
  "geometry2",
  ...TRANSFORM_GEOM2_ALIASES,
];

const TRANSFORM_NUMBER_KEYS: readonly string[] = [
  "distance",
  ...TRANSFORM_DISTANCE_ALIASES,
  "srid",
  ...TRANSFORM_SRID_ALIASES,
  "simplifyTolerance",
  ...TRANSFORM_SIMPLIFY_ALIASES,
];

const GEOMETRY_TRANSFORM_DIRECT_KEYS: readonly string[] = [
  ...TRANSFORM_STRING_KEYS,
  ...TRANSFORM_GEOM_KEYS,
  ...TRANSFORM_NUMBER_KEYS,
];

const isSetLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

const isMapLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const hasForbiddenOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_SPATIAL_OWN_KEYS.has(key),
  );

/**
 * Recursively reject non-plain objects, containers, BigInt/non-finite numbers,
 * circular references, Symbol keys, and prototype-pollution own properties.
 */
export function hasUnsafeOrDirtyDirectValue(
  val: unknown,
  seen: WeakSet<object>,
): boolean {
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "bigint"
  ) {
    return true;
  }
  if (typeof val === "number") {
    return !Number.isFinite(val);
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val) || isSetLike(val) || isMapLike(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasUnsafeOrDirtyDirectValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || hasForbiddenOwnKeys(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) =>
      FORBIDDEN_SPATIAL_OWN_KEYS.has(k) ||
      hasUnsafeOrDirtyDirectValue(child, seen),
  );
  seen.delete(val);
  return dirty;
}

/**
 * Predicate verifying Direct MCP geometry input is a string or a clean plain
 * serializable GeoJSON object without unsafe/dirty nested values.
 */
export function isValidDirectGeometryInput(val: unknown): boolean {
  if (typeof val === "string") {
    return true;
  }
  if (
    isPlainZeroArgObject(val) &&
    !hasUnsafeOrDirtyDirectValue(val, new WeakSet())
  ) {
    try {
      JSON.stringify(val);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Direct MCP numeric preprocessor that converts `null` -> `undefined` and `-0` -> `0`
 * while passing invalid types through untouched so Zod reports real type names
 * instead of internal sentinel symbols.
 */
export const directSpatialOptionalNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/**
 * Direct MCP geometry coercer: accepts WKT/EWKT/GeoJSON strings or clean plain
 * GeoJSON objects only; passes `undefined` and invalid non-object/dirty values
 * through to Zod so error messages report real received types without symbol leaks.
 */
export function coerceDirectGeometryData(val: unknown): unknown {
  if (val === undefined || typeof val === "string") {
    return val;
  }
  if (
    isPlainZeroArgObject(val) &&
    !hasUnsafeOrDirtyDirectValue(val, new WeakSet())
  ) {
    try {
      return JSON.stringify(val);
    } catch {
      return val;
    }
  }
  return val;
}

/**
 * Direct MCP optional geometry coercer: treats `null` / `undefined` as `undefined`,
 * forwarding other values for string/blank/GeoJSON validation.
 */
export function coerceDirectOptionalGeometryData(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceDirectGeometryData(val);
}

/**
 * Direct MCP preprocessor for `sqlite_spatialite_index` (strict plain object,
 * literal documented aliases, no `tableName` derivation or container unwrapping).
 */
export function preprocessSpatialIndexDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, SPATIAL_INDEX_STRING_KEYS);
  for (const key of SPATIAL_INDEX_STRING_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(clean, key) &&
      typeof clean[key] !== "string"
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }

  resolveDirectAliasGroup(clean, "tableName", INDEX_TABLE_ALIASES);
  resolveDirectAliasGroup(clean, "geometryColumn", INDEX_GEOM_COL_ALIASES);
  resolveDirectAliasGroup(clean, "action", INDEX_ACTION_ALIASES);
  resolveDirectAliasGroup(clean, "schema", SCHEMA_ALIASES);

  return clean;
}

/**
 * Direct MCP preprocessor for `sqlite_spatialite_transform` (strict plain object,
 * literal documented aliases, strict numeric & GeoJSON object validation).
 */
export function preprocessGeometryTransformDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, GEOMETRY_TRANSFORM_DIRECT_KEYS);

  for (const key of TRANSFORM_STRING_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(clean, key) &&
      typeof clean[key] !== "string"
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }
  for (const key of TRANSFORM_GEOM_KEYS) {
    if (Object.prototype.hasOwnProperty.call(clean, key)) {
      if (!isValidDirectGeometryInput(clean[key])) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
    }
  }
  for (const key of TRANSFORM_NUMBER_KEYS) {
    if (Object.prototype.hasOwnProperty.call(clean, key)) {
      const numVal = clean[key];
      if (typeof numVal !== "number" || !Number.isFinite(numVal)) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
    }
  }

  // [INTENT] When distance/radius/width is also provided alongside `tolerance` and no explicit
  // simplifyTolerance/simplify was given, treat `tolerance` as buffer simplifyTolerance rather than distance.
  const hasSimplifyTol =
    clean["simplifyTolerance"] !== undefined ||
    clean["simplify"] !== undefined ||
    clean["simplify_tolerance"] !== undefined;
  const hasPrimaryDistance =
    clean["distance"] !== undefined ||
    clean["radius"] !== undefined ||
    clean["width"] !== undefined;
  if (
    !hasSimplifyTol &&
    hasPrimaryDistance &&
    clean["tolerance"] !== undefined
  ) {
    clean["simplifyTolerance"] = clean["tolerance"];
  }

  resolveDirectAliasGroup(clean, "operation", TRANSFORM_OP_ALIASES);
  resolveDirectAliasGroup(clean, "geometry1", TRANSFORM_GEOM1_ALIASES);
  resolveDirectAliasGroup(clean, "geometry2", TRANSFORM_GEOM2_ALIASES);
  resolveDirectAliasGroup(clean, "distance", TRANSFORM_DISTANCE_ALIASES);
  resolveDirectAliasGroup(clean, "srid", TRANSFORM_SRID_ALIASES);
  resolveDirectAliasGroup(clean, "simplifyTolerance", TRANSFORM_SIMPLIFY_ALIASES);

  return clean;
}
