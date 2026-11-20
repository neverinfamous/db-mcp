/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_spatialite_load` and `sqlite_spatialite_create_table`.
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain zero-arg objects only, strips `null`/`undefined` on
 * documented optional fields, rejects non-plain objects, containers
 * (`Set`/`Map`/unexpected `Array`/`TypedArray`), `BigInt`, `Symbol` keys, own
 * `__proto__`/`constructor`/`prototype`, cyclic references, blank canonical
 * overrides, and Code Mode coercions while resolving documented registration
 * aliases literally.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { hasUnsafeOrDirtyDirectValue } from "./index-transform-direct-preprocess.js";
import {
  coerceDirectSpatialNumber,
  extractSafeDirectSpatialRecord,
  INVALID_SPATIAL_DIRECT_INPUT,
  omitNullishDocumentedKeys,
  resolveDirectAliasGroup,
  SCHEMA_ALIASES,
} from "./query-analysis-direct-preprocess.js";

export const LOAD_FORCE_RELOAD_ALIASES = [
  "force",
  "reload",
  "reloadExtension",
  "reload_extension",
] as const;

const LOAD_SPATIALITE_DIRECT_KEYS: readonly string[] = [
  "forceReload",
  ...LOAD_FORCE_RELOAD_ALIASES,
];

export const CREATE_TABLE_NAME_ALIASES = ["table", "tbl", "name"] as const;

export const CREATE_SCHEMA_ALIASES = SCHEMA_ALIASES;

export const CREATE_GEOM_COL_ALIASES = [
  "geomColumn",
  "column",
  "col",
  "geom",
  "geometry",
] as const;

export const CREATE_GEOM_TYPE_ALIASES = ["type", "geomType"] as const;

export const CREATE_SRID_ALIASES = ["epsg", "crs", "srs"] as const;

export const CREATE_DIMENSION_ALIASES = [
  "dim",
  "dims",
  "dimensions",
  "coordDimension",
] as const;

export const CREATE_ADDCOLS_ALIASES = [
  "columns",
  "extraColumns",
  "fields",
] as const;

export const ADD_COL_NAME_ALIASES = ["column", "col", "columnName"] as const;
export const ADD_COL_TYPE_ALIASES = ["dataType", "dtype"] as const;

const ADDITIONAL_COL_DIRECT_KEYS: readonly string[] = [
  "name",
  ...ADD_COL_NAME_ALIASES,
  "type",
  ...ADD_COL_TYPE_ALIASES,
];

const ADDITIONAL_COL_DIRECT_KEY_SET = new Set<string>(
  ADDITIONAL_COL_DIRECT_KEYS,
);

const CREATE_TABLE_STRING_KEYS: readonly string[] = [
  "tableName",
  ...CREATE_TABLE_NAME_ALIASES,
  "schema",
  ...CREATE_SCHEMA_ALIASES,
  "geometryColumn",
  ...CREATE_GEOM_COL_ALIASES,
  "geometryType",
  ...CREATE_GEOM_TYPE_ALIASES,
  "dimension",
  ...CREATE_DIMENSION_ALIASES,
];

const CREATE_TABLE_SRID_KEYS: readonly string[] = [
  "srid",
  ...CREATE_SRID_ALIASES,
];

const CREATE_TABLE_ADDCOLS_KEYS: readonly string[] = [
  "additionalColumns",
  ...CREATE_ADDCOLS_ALIASES,
];

const CREATE_TABLE_DIRECT_KEYS: readonly string[] = [
  ...CREATE_TABLE_STRING_KEYS,
  ...CREATE_TABLE_SRID_KEYS,
  ...CREATE_TABLE_ADDCOLS_KEYS,
];

function normalizeDirectAdditionalColumnItem(
  item: unknown,
): Record<string, unknown> | symbol {
  if (!isPlainZeroArgObject(item) || !isRecord(item)) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  const itemKeys = Object.keys(item);
  if (itemKeys.some((k) => !ADDITIONAL_COL_DIRECT_KEY_SET.has(k))) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  const cleanItem = omitNullishDocumentedKeys(item, ADDITIONAL_COL_DIRECT_KEYS);
  for (const key of ADDITIONAL_COL_DIRECT_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(cleanItem, key) &&
      typeof cleanItem[key] !== "string"
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }
  resolveDirectAliasGroup(cleanItem, "name", ADD_COL_NAME_ALIASES);
  resolveDirectAliasGroup(cleanItem, "type", ADD_COL_TYPE_ALIASES);
  return cleanItem;
}

/**
 * Direct MCP preprocessor for `sqlite_spatialite_load` (strict plain zero-arg
 * object, literal boolean values, documented aliases only).
 */
export function preprocessLoadSpatialiteDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, LOAD_SPATIALITE_DIRECT_KEYS);
  for (const key of LOAD_SPATIALITE_DIRECT_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(clean, key) &&
      typeof clean[key] !== "boolean"
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }

  resolveDirectAliasGroup(clean, "forceReload", LOAD_FORCE_RELOAD_ALIASES);
  return clean;
}

/**
 * Direct MCP preprocessor for `sqlite_spatialite_create_table` (strict plain
 * zero-arg object, literal scalar types and documented column-object items,
 * blank canonical override preservation, no Code Mode coercions or shorthands).
 */
export function preprocessCreateSpatialTableDirectInput(
  rawVal: unknown,
): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }
  if (hasUnsafeOrDirtyDirectValue(safe, new WeakSet())) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  const clean = omitNullishDocumentedKeys(safe, CREATE_TABLE_DIRECT_KEYS);

  for (const key of CREATE_TABLE_STRING_KEYS) {
    if (
      Object.prototype.hasOwnProperty.call(clean, key) &&
      typeof clean[key] !== "string"
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }

  for (const key of CREATE_TABLE_SRID_KEYS) {
    if (Object.prototype.hasOwnProperty.call(clean, key)) {
      const coerced = coerceDirectSpatialNumber(clean[key]);
      if (coerced === INVALID_SPATIAL_DIRECT_INPUT) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
      clean[key] = coerced;
    }
  }

  for (const key of CREATE_TABLE_ADDCOLS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(clean, key)) {
      const rawCols = clean[key];
      if (!Array.isArray(rawCols)) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
      const normalizedCols: Record<string, unknown>[] = [];
      for (const item of rawCols) {
        const normItem = normalizeDirectAdditionalColumnItem(item);
        if (!isRecord(normItem)) {
          return INVALID_SPATIAL_DIRECT_INPUT;
        }
        normalizedCols.push(normItem);
      }
      clean[key] = normalizedCols;
    }
  }

  resolveDirectAliasGroup(clean, "tableName", CREATE_TABLE_NAME_ALIASES);
  resolveDirectAliasGroup(clean, "schema", CREATE_SCHEMA_ALIASES);
  resolveDirectAliasGroup(clean, "geometryColumn", CREATE_GEOM_COL_ALIASES);
  resolveDirectAliasGroup(clean, "geometryType", CREATE_GEOM_TYPE_ALIASES);
  resolveDirectAliasGroup(clean, "srid", CREATE_SRID_ALIASES);
  resolveDirectAliasGroup(clean, "dimension", CREATE_DIMENSION_ALIASES);
  resolveDirectAliasGroup(clean, "additionalColumns", CREATE_ADDCOLS_ALIASES);

  if (typeof clean["schema"] === "string") {
    const trimmedSchema = clean["schema"].trim();
    if (trimmedSchema === "") {
      clean["schema"] = "";
    } else if (trimmedSchema.toLowerCase() === "main") {
      if (
        typeof clean["tableName"] === "string" &&
        clean["tableName"].trim() !== "" &&
        !clean["tableName"].includes(".")
      ) {
        clean["tableName"] = `${trimmedSchema}.${clean["tableName"].trim()}`;
      }
      Reflect.deleteProperty(clean, "schema");
    } else {
      clean["schema"] = trimmedSchema;
    }
  }

  return clean;
}
