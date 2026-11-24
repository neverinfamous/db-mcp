import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import { INVALID_CORE_QUERY_INPUT } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  IMPORT_ADDITIONAL_DATA_ALIASES,
  IMPORT_DATA_ALIASES,
  IMPORT_FORMAT_ALIASES,
  IMPORT_GEOM_COL_ALIASES,
  IMPORT_SCHEMA_ALIASES,
  IMPORT_SRID_ALIASES,
  IMPORT_TABLE_ALIASES,
  inferSpatialImportFormat,
  parseSafeJsonAdditionalData,
} from "./import-direct-preprocess.js";
import {
  hasUnsafeAdditionalDataInput,
  hasUnsafeColumnRecord,
  hasUnsafeGeoDataInput,
  hasUnsafeStrictNestedValue,
  isMapObject,
  isSetObject,
  unwrapCleanSingleCollection,
} from "./import-guards.js";
import {
  extractSafeSpatialRecord,
  hasForbiddenContainerKey,
  resolveAliasGroup,
} from "./query-analysis-preprocess.js";
import { coerceSingleString } from "./schema-coercers.js";
import { deriveTableNameFromGeometryColumn } from "./table-helpers.js";

const DATA_KEY_SET = new Set<string>(["data", ...IMPORT_DATA_ALIASES]);
const ADDITIONAL_DATA_KEY_SET = new Set<string>([
  "additionalData",
  ...IMPORT_ADDITIONAL_DATA_ALIASES,
]);

/**
 * Coerce `additionalData` from JSON strings, clean `Map` instances, and 1-item
 * `Array`/`Set` wrappers while rejecting prototype-pollution keys inside JSON.
 */
export function coerceAdditionalData(val: unknown): unknown {
  if (val === null || val === undefined) return undefined;
  const unwrapped = unwrapCleanSingleCollection(val);
  if (!unwrapped.ok) {
    return INVALID_CORE_QUERY_INPUT;
  }
  const inner = unwrapped.value;
  if (isSetObject(inner) && Array.from(inner).length === 0) {
    return undefined;
  }
  if (Array.isArray(inner) && inner.length === 0) {
    return undefined;
  }
  if (isMapObject(inner)) {
    if (
      hasExtraContainerProperties(inner, false) ||
      hasForbiddenContainerKey(inner)
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const rec: Record<string, unknown> = {};
    for (const [k, v] of inner.entries()) {
      const keyStr = typeof k === "string" ? k : String(k);
      Object.defineProperty(rec, keyStr, {
        value: v,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return hasUnsafeColumnRecord(rec) ? INVALID_CORE_QUERY_INPUT : rec;
  }
  if (typeof inner === "string") {
    const trimmed = inner.trim();
    if (trimmed === "" || /^(['"`])\s*\1$/.test(trimmed)) {
      return undefined;
    }
    const parsed = parseSafeJsonAdditionalData(trimmed);
    if (parsed.ok) {
      return parsed.value;
    }
    if (parsed.unsafe) {
      return INVALID_CORE_QUERY_INPUT;
    }
  }
  return inner;
}

/**
 * Recursively unwrap 1-item `Array`/`Set` wrappers around spatial import `data`.
 */
export function unwrapSingleDataItem(val: unknown): unknown {
  const unwrapped = unwrapCleanSingleCollection(val);
  return unwrapped.ok ? unwrapped.value : INVALID_CORE_QUERY_INPUT;
}

function extractSafeSpatialImportRecord(rawVal: unknown): unknown {
  let candidate = rawVal;
  while (isSetObject(candidate) || Array.isArray(candidate)) {
    const isArr = Array.isArray(candidate);
    if (
      hasExtraContainerProperties(candidate, isArr) ||
      Object.getOwnPropertySymbols(candidate).length > 0
    ) {
      return INVALID_CORE_QUERY_INPUT;
    }
    const items: unknown[] = Array.isArray(candidate)
      ? candidate
      : Array.from(candidate);
    if (items.length !== 1 || typeof items[0] !== "object" || items[0] === null) {
      return INVALID_CORE_QUERY_INPUT;
    }
    candidate = items[0];
  }
  return extractSafeSpatialRecord(candidate);
}

function hasUnsafeSpatialImportEntries(safe: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(safe)) {
    if (ADDITIONAL_DATA_KEY_SET.has(k)) {
      if (hasUnsafeAdditionalDataInput(v)) {
        return true;
      }
    } else if (DATA_KEY_SET.has(k)) {
      if (hasUnsafeGeoDataInput(v)) {
        return true;
      }
    } else if (hasUnsafeStrictNestedValue(v)) {
      return true;
    }
  }
  return false;
}

function detectCodeModeDataAliasFlags(safe: Record<string, unknown>): {
  hadWktAlias: boolean;
  hadGeojsonAlias: boolean;
} {
  const isNonBlankValue = (val: unknown): boolean =>
    val !== undefined &&
    val !== null &&
    !(typeof val === "string" && val.trim() === "");

  const hasCanonicalData = isNonBlankValue(safe["data"]);
  let winningDataAlias: string | undefined;
  if (!hasCanonicalData) {
    for (const alias of IMPORT_DATA_ALIASES) {
      if (isNonBlankValue(safe[alias])) {
        winningDataAlias = alias;
        break;
      }
    }
  }
  return {
    hadWktAlias: winningDataAlias === "wkt",
    hadGeojsonAlias: winningDataAlias === "geojson",
  };
}

/**
 * Normalize and harden Code Mode input parameters for `sqlite_spatialite_import`.
 */
export function preprocessSpatialImportInput(rawVal: unknown): unknown {
  const safe = extractSafeSpatialImportRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  if (hasUnsafeSpatialImportEntries(safe)) {
    return INVALID_CORE_QUERY_INPUT;
  }

  const { hadWktAlias, hadGeojsonAlias } = detectCodeModeDataAliasFlags(safe);

  resolveAliasGroup(safe, "tableName", IMPORT_TABLE_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "format", IMPORT_FORMAT_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "data", IMPORT_DATA_ALIASES);
  resolveAliasGroup(safe, "geometryColumn", IMPORT_GEOM_COL_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(safe, "srid", IMPORT_SRID_ALIASES);
  resolveAliasGroup(safe, "additionalData", IMPORT_ADDITIONAL_DATA_ALIASES);
  resolveAliasGroup(safe, "schema", IMPORT_SCHEMA_ALIASES, {
    unwrapSingleString: true,
  });

  if (safe["data"] !== undefined) {
    safe["data"] = unwrapSingleDataItem(safe["data"]);
  }

  const unwrappedFormat = coerceSingleString(safe["format"]);
  if (unwrappedFormat === undefined) {
    Reflect.deleteProperty(safe, "format");
  } else if (typeof unwrappedFormat === "string") {
    safe["format"] = unwrappedFormat;
  }

  const unwrappedSchema = coerceSingleString(safe["schema"]);
  if (unwrappedSchema === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  deriveTableNameFromGeometryColumn(
    safe,
    typeof unwrappedSchema === "string" ? unwrappedSchema : undefined,
  );

  for (const key of [
    "tableName",
    "data",
    "geometryColumn",
    "srid",
    "additionalData",
  ] as const) {
    if (safe[key] === null || safe[key] === undefined) {
      Reflect.deleteProperty(safe, key);
    }
  }

  if (
    safe["format"] === undefined ||
    (typeof safe["format"] === "string" && safe["format"].trim() === "")
  ) {
    const inferred = inferSpatialImportFormat(
      safe["data"],
      hadWktAlias,
      hadGeojsonAlias,
    );
    if (inferred !== undefined) {
      safe["format"] = inferred;
    }
  }

  return safe;
}
