import {
  INVALID_CORE_QUERY_INPUT,
} from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { coerceGeometryData, coerceSingleString } from "./schema-coercers.js";
import { deriveTableNameFromGeometryColumn } from "./table-helpers.js";
import {
  extractSafeSpatialRecord,
  hasForbiddenContainerKey,
  resolveAliasGroup,
} from "./query-analysis-preprocess.js";
import { SCHEMA_ALIASES } from "./query-analysis-direct-preprocess.js";
import {
  INDEX_ACTION_ALIASES,
  INDEX_GEOM_COL_ALIASES,
  INDEX_TABLE_ALIASES,
  TRANSFORM_DISTANCE_ALIASES,
  TRANSFORM_GEOM1_ALIASES,
  TRANSFORM_GEOM2_ALIASES,
  TRANSFORM_OP_ALIASES,
  TRANSFORM_SIMPLIFY_ALIASES,
  TRANSFORM_SRID_ALIASES,
} from "./index-transform-direct-preprocess.js";

function isSetObject(val: unknown): val is object & Iterable<unknown> {
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

function isUnsetValue(val: unknown): boolean {
  return (
    val === undefined ||
    val === null ||
    (typeof val === "string" && val.trim() === "")
  );
}

/**
 * Recursively reject non-plain objects, dirty containers, Symbol keys, and
 * prototype-pollution own properties inside nested values (including GeoJSON).
 */
function hasUnsafeOrDirtyNestedValue(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isSetObject(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasUnsafeOrDirtyNestedValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasUnsafeOrDirtyNestedValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasForbiddenContainerKey(val)
  ) {
    return true;
  }
  seen.add(val);
  const dirty = Object.values(val).some((v) =>
    hasUnsafeOrDirtyNestedValue(v, seen),
  );
  seen.delete(val);
  return dirty;
}

function extractSafeIndexTransformRecord(rawVal: unknown): unknown {
  let candidate: unknown = rawVal;
  if (isSetObject(candidate)) {
    if (
      hasExtraContainerProperties(candidate, false) ||
      Object.getOwnPropertySymbols(candidate).length > 0
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const items = Array.from(candidate);
    if (
      items.length !== 1 ||
      typeof items[0] !== "object" ||
      items[0] === null ||
      Array.isArray(items[0]) ||
      isSetObject(items[0])
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    candidate = items[0];
  } else if (Array.isArray(candidate)) {
    if (
      hasExtraContainerProperties(candidate, true) ||
      Object.getOwnPropertySymbols(candidate).length > 0
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    if (
      candidate.length !== 1 ||
      typeof candidate[0] !== "object" ||
      candidate[0] === null ||
      Array.isArray(candidate[0]) ||
      isSetObject(candidate[0])
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    candidate = candidate[0];
  }

  const safe = extractSafeSpatialRecord(candidate);
  if (!isRecord(safe)) {
    return safe;
  }
  for (const val of Object.values(safe)) {
    if (hasUnsafeOrDirtyNestedValue(val)) {
      return INVALID_CORE_QUERY_INPUT;
    }
  }
  return safe;
}

/**
 * Coerce optional GeoJSON/WKT input while treating null, blank strings, and empty
 * 0-item Array/Set containers as `undefined`.
 */
export function coerceOptionalGeometryData(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isSetObject(val)) {
    if (Array.from(val).length === 0) {
      return undefined;
    }
  }
  if (Array.isArray(val) && val.length === 0) {
    return undefined;
  }
  const coerced = coerceGeometryData(val);
  if (typeof coerced === "string" && coerced.trim() === "") {
    return undefined;
  }
  return coerced;
}

/**
 * Normalize and harden input parameters for `sqlite_spatialite_index`.
 */
export function preprocessSpatialIndexInput(rawVal: unknown): unknown {
  const safe = extractSafeIndexTransformRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  resolveAliasGroup(safe, "tableName", INDEX_TABLE_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "geometryColumn", INDEX_GEOM_COL_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "action", INDEX_ACTION_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "schema", SCHEMA_ALIASES, {
    unwrapSingleString: true,
  });

  if (safe["tableName"] === null || safe["tableName"] === undefined) {
    Reflect.deleteProperty(safe, "tableName");
  }
  if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  const rawSchema = coerceSingleString(safe["schema"]);
  deriveTableNameFromGeometryColumn(
    safe,
    typeof rawSchema === "string" ? rawSchema : undefined,
  );

  return safe;
}

/**
 * Normalize and harden input parameters for `sqlite_spatialite_transform`.
 */
export function preprocessGeometryTransformInput(rawVal: unknown): unknown {
  const safe = extractSafeIndexTransformRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  // [INTENT] When distance/radius/width is also provided alongside `tolerance` and no explicit
  // simplifyTolerance/simplify was given, treat `tolerance` as buffer simplifyTolerance rather than distance.
  const hasSimplifyTol =
    !isUnsetValue(safe["simplifyTolerance"]) ||
    !isUnsetValue(safe["simplify"]) ||
    !isUnsetValue(safe["simplify_tolerance"]);
  const hasPrimaryDistance =
    !isUnsetValue(safe["distance"]) ||
    !isUnsetValue(safe["radius"]) ||
    !isUnsetValue(safe["width"]);
  if (
    !hasSimplifyTol &&
    hasPrimaryDistance &&
    !isUnsetValue(safe["tolerance"])
  ) {
    safe["simplifyTolerance"] = safe["tolerance"];
  }

  resolveAliasGroup(safe, "operation", TRANSFORM_OP_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "geometry1", TRANSFORM_GEOM1_ALIASES);
  resolveAliasGroup(safe, "geometry2", TRANSFORM_GEOM2_ALIASES);
  resolveAliasGroup(safe, "distance", TRANSFORM_DISTANCE_ALIASES);
  resolveAliasGroup(safe, "srid", TRANSFORM_SRID_ALIASES);
  resolveAliasGroup(safe, "simplifyTolerance", TRANSFORM_SIMPLIFY_ALIASES);

  for (const requiredKey of ["operation", "geometry1"] as const) {
    if (safe[requiredKey] === null || safe[requiredKey] === undefined) {
      Reflect.deleteProperty(safe, requiredKey);
    }
  }

  return safe;
}
