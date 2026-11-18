/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_spatialite_query` and `sqlite_spatialite_analyze`.
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/`TypedArray`/dirty arrays),
 * `Symbol` keys, own `__proto__`/`constructor`/`prototype`, blank canonical
 * overrides, and JSON/numeric/boolean string coercions while resolving
 * documented registration aliases literally.
 */

import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP input contains disallowed types or dirty containers. */
export const INVALID_SPATIAL_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-spatial-direct-input",
);

export const FORBIDDEN_SPATIAL_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const QUERY_ALIASES = [
  "sql",
  "statement",
  "q",
  "sqlQuery",
  "sql_query",
] as const;

export const PARAMS_ALIASES = [
  "parameters",
  "values",
  "args",
  "queryParams",
  "query_params",
] as const;

export const LIMIT_ALIASES = [
  "maxRows",
  "max_rows",
  "maxResults",
  "max_results",
] as const;

export const ANALYSIS_TYPE_ALIASES = [
  "type",
  "analysis",
  "op",
  "operation",
  "action",
  "mode",
  "analysis_type",
] as const;

export const SOURCE_TABLE_ALIASES = [
  "table",
  "tableName",
  "tbl",
  "source",
  "table_name",
  "source_table",
] as const;

export const TARGET_TABLE_ALIASES = ["target", "target_table"] as const;

export const GEOMETRY_COLUMN_ALIASES = [
  "geomColumn",
  "column",
  "col",
  "geom",
  "geometry",
  "sourceGeometryColumn",
  "sourceColumn",
  "geometry_column",
  "geom_column",
  "source_geometry_column",
  "source_column",
] as const;

export const TARGET_GEOMETRY_COLUMN_ALIASES = [
  "targetGeomColumn",
  "targetColumn",
  "targetCol",
  "targetGeom",
  "target_geometry_column",
  "target_geom_column",
  "target_column",
  "target_col",
  "target_geom",
] as const;

export const SCHEMA_ALIASES = ["database", "db", "alias"] as const;

const SPATIAL_QUERY_DIRECT_KEYS: readonly string[] = [
  "query",
  ...QUERY_ALIASES,
  "params",
  ...PARAMS_ALIASES,
  "limit",
  ...LIMIT_ALIASES,
];

const SPATIAL_ANALYSIS_DIRECT_KEYS: readonly string[] = [
  "analysisType",
  ...ANALYSIS_TYPE_ALIASES,
  "sourceTable",
  ...SOURCE_TABLE_ALIASES,
  "targetTable",
  ...TARGET_TABLE_ALIASES,
  "geometryColumn",
  ...GEOMETRY_COLUMN_ALIASES,
  "targetGeometryColumn",
  ...TARGET_GEOMETRY_COLUMN_ALIASES,
  "limit",
  ...LIMIT_ALIASES,
  "excludeSelf",
  "exclude_self",
  "includeGeometry",
  "include_geometry",
  "schema",
  ...SCHEMA_ALIASES,
  "sourceSchema",
  "source_schema",
  "targetSchema",
  "target_schema",
];

const isSetLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

const isMapLike = (val: unknown): boolean =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const hasOwnProto = (val: object): boolean =>
  Object.hasOwn(val, "__proto__") ||
  Object.getOwnPropertyNames(val).includes("__proto__");

const hasForbiddenOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_SPATIAL_OWN_KEYS.has(key),
  );

const isBindableSpecialObject = (val: object): boolean =>
  val instanceof Date ||
  Object.prototype.toString.call(val) === "[object Date]" ||
  ArrayBuffer.isView(val) ||
  isArrayBuffer(val);

const hasDirtySpatialBindValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isSetLike(val) || isMapLike(val)) {
    return true;
  }
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (isBindableSpecialObject(val)) {
    return false;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDirtySpatialBindValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) => k === "__proto__" || hasDirtySpatialBindValue(child, seen),
  );
  seen.delete(val);
  return dirty;
};

/** Direct registration preprocessor converting JSON `null` to `undefined`. */
export const directSpatialNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

/** Direct preprocessor for numeric `limit` (`null` -> `undefined`, `-0` -> `0`, rejects strings/BigInts/containers). */
export const coerceDirectSpatialNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return INVALID_SPATIAL_DIRECT_INPUT;
};

/**
 * Direct preprocessor for SQL bind parameters (`null` -> `undefined`, accepts clean arrays or
 * plain zero-arg records with SQLite bindable leaf values; rejects JSON strings, `Set`, `Map`,
 * `TypedArray`, top-level `Date`/`Buffer`/classes, extra array props, Symbols, and `__proto__`).
 */
export const coerceDirectSpatialParams = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    const seen = new WeakSet([val]);
    if (val.some((item) => hasDirtySpatialBindValue(item, seen))) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    return val;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    const seen = new WeakSet([val]);
    const copy: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(val)) {
      if (k === "__proto__" || hasDirtySpatialBindValue(child, seen)) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
      Object.defineProperty(copy, k, {
        value: child,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy;
  }
  return INVALID_SPATIAL_DIRECT_INPUT;
};

export const extractSafeDirectSpatialRecord = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  if (hasForbiddenOwnKeys(rawVal)) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (FORBIDDEN_SPATIAL_OWN_KEYS.has(k)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const omitNullishDocumentedKeys = (
  obj: Record<string, unknown>,
  documentedKeys: readonly string[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (documentedKeys.includes(k) && (v === null || v === undefined)) {
      continue;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const resolveDirectAliasGroup = (
  record: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  const canonicalExists =
    Object.prototype.hasOwnProperty.call(record, canonical) &&
    record[canonical] !== undefined;

  if (!canonicalExists) {
    for (const alias of aliases) {
      if (
        Object.prototype.hasOwnProperty.call(record, alias) &&
        record[alias] !== undefined
      ) {
        Object.defineProperty(record, canonical, {
          value: record[alias],
          enumerable: true,
          writable: true,
          configurable: true,
        });
        break;
      }
    }
  }

  for (const alias of aliases) {
    Reflect.deleteProperty(record, alias);
  }
};

/** Direct MCP preprocessor for `sqlite_spatialite_query` (strict plain object, literal aliases). */
export function preprocessSpatialQueryDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, SPATIAL_QUERY_DIRECT_KEYS);
  resolveDirectAliasGroup(clean, "query", QUERY_ALIASES);
  resolveDirectAliasGroup(clean, "params", PARAMS_ALIASES);
  resolveDirectAliasGroup(clean, "limit", LIMIT_ALIASES);
  return clean;
}

/** Direct MCP preprocessor for `sqlite_spatialite_analyze` (strict plain object, literal aliases). */
export function preprocessSpatialAnalysisDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, SPATIAL_ANALYSIS_DIRECT_KEYS);
  resolveDirectAliasGroup(clean, "analysisType", ANALYSIS_TYPE_ALIASES);
  resolveDirectAliasGroup(clean, "sourceTable", SOURCE_TABLE_ALIASES);
  resolveDirectAliasGroup(clean, "targetTable", TARGET_TABLE_ALIASES);
  resolveDirectAliasGroup(clean, "geometryColumn", GEOMETRY_COLUMN_ALIASES);
  resolveDirectAliasGroup(
    clean,
    "targetGeometryColumn",
    TARGET_GEOMETRY_COLUMN_ALIASES,
  );
  resolveDirectAliasGroup(clean, "limit", LIMIT_ALIASES);
  resolveDirectAliasGroup(clean, "excludeSelf", ["exclude_self"]);
  resolveDirectAliasGroup(clean, "includeGeometry", ["include_geometry"]);
  resolveDirectAliasGroup(clean, "schema", SCHEMA_ALIASES);
  resolveDirectAliasGroup(clean, "sourceSchema", ["source_schema"]);
  resolveDirectAliasGroup(clean, "targetSchema", ["target_schema"]);
  return clean;
}
