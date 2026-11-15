import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../codemode/normalization/primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_CORE_QUERY_INPUT } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  hasUnsafeAdditionalDataInput,
  hasUnsafeColumnRecord,
  hasUnsafeGeoDataInput,
  hasUnsafeStrictNestedValue,
  isMapObject,
  isSetObject,
  unwrapCleanSingleCollection,
} from "./import-guards.js";
import { VALID_WKT_TYPES } from "./import-helpers.js";
import {
  extractSafeSpatialRecord,
  hasForbiddenContainerKey,
  resolveAliasGroup,
} from "./query-analysis-preprocess.js";
import { coerceSingleString } from "./schema-coercers.js";
import { deriveTableNameFromGeometryColumn } from "./table-helpers.js";

const IMPORT_TABLE_ALIASES = [
  "table",
  "tbl",
  "name",
  "sourceTable",
  "targetTable",
  "target",
  "table_name",
  "source_table",
  "target_table",
] as const;

const IMPORT_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

const IMPORT_FORMAT_ALIASES = [
  "type",
  "sourceFormat",
  "inputFormat",
  "source_format",
  "input_format",
] as const;

const IMPORT_DATA_ALIASES = [
  "geometry",
  "geom",
  "wkt",
  "geojson",
  "value",
  "input",
] as const;

const IMPORT_GEOM_COL_ALIASES = [
  "geomColumn",
  "geomCol",
  "column",
  "col",
  "columnName",
  "colName",
  "geometry_column",
  "geom_column",
  "column_name",
  "col_name",
] as const;

const IMPORT_SRID_ALIASES = ["epsg", "crs", "srs"] as const;

const IMPORT_ADDITIONAL_DATA_ALIASES = [
  "properties",
  "attributes",
  "values",
  "extra",
  "extraData",
  "additionalColumns",
  "otherColumns",
  "additional_data",
  "extra_data",
  "additional_columns",
  "other_columns",
] as const;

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
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(
          trimmed,
          (
            _key: string,
            v: unknown,
            context?: { source?: string },
          ): unknown => {
            if (
              typeof v === "number" &&
              !Number.isSafeInteger(v) &&
              typeof context?.source === "string" &&
              /^-?\d+$/.test(context.source)
            ) {
              return BigInt(context.source);
            }
            return v;
          },
        );
        if (isPlainZeroArgObject(parsed)) {
          if (hasUnsafeStrictNestedValue(parsed)) {
            return INVALID_CORE_QUERY_INPUT;
          }
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string
      }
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

/**
 * Normalize and harden input parameters for `sqlite_spatialite_import`.
 */
export function preprocessSpatialImportInput(rawVal: unknown): unknown {
  const safe = extractSafeSpatialImportRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  for (const [k, v] of Object.entries(safe)) {
    if (ADDITIONAL_DATA_KEY_SET.has(k)) {
      if (hasUnsafeAdditionalDataInput(v)) {
        return INVALID_CORE_QUERY_INPUT;
      }
    } else if (DATA_KEY_SET.has(k)) {
      if (hasUnsafeGeoDataInput(v)) {
        return INVALID_CORE_QUERY_INPUT;
      }
    } else if (hasUnsafeStrictNestedValue(v)) {
      return INVALID_CORE_QUERY_INPUT;
    }
  }

  const isNonBlankValue = (val: unknown): boolean =>
    val !== undefined &&
    val !== null &&
    !(typeof val === "string" && val.trim() === "");

  const hadWktAlias = isNonBlankValue(safe["wkt"]);
  const hadGeojsonAlias = isNonBlankValue(safe["geojson"]);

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
    const rawDataVal = safe["data"];
    const isPlainDataRecord = isPlainZeroArgObject(rawDataVal);
    if (hadWktAlias) {
      safe["format"] = "wkt";
    } else if (hadGeojsonAlias || isPlainDataRecord) {
      safe["format"] = "geojson";
    } else if (typeof rawDataVal === "string") {
      const trimmedData = rawDataVal.trim();
      const upperData = trimmedData.toUpperCase();
      if (trimmedData.startsWith("{")) {
        safe["format"] = "geojson";
      } else if (
        /^SRID\b/i.test(trimmedData) ||
        upperData.startsWith("SRID=") ||
        VALID_WKT_TYPES.some((t) => upperData.startsWith(t))
      ) {
        safe["format"] = "wkt";
      }
    }
  }

  return safe;
}
