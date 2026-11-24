/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_spatialite_import`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `codemode/` or other tool handlers).
 * Accepts clean plain zero-arg objects only, strips `null`/`undefined` optional
 * documented fields, rejects non-plain objects, containers (`Set`/`Map`/arrays/
 * TypedArrays), `BigInt` in `srid` or GeoJSON geometry, `Symbol` keys, own
 * `__proto__`/`constructor`/`prototype`, blank canonical overrides, and
 * Code Mode `tableName` derivation while resolving documented aliases literally.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  hasUnsafeColumnRecord,
  hasUnsafeDirectGeoDataInput,
  hasUnsafeStrictNestedValue,
} from "./import-guards.js";
import { VALID_WKT_TYPES } from "./import-helpers.js";
import {
  coerceDirectSpatialNumber,
  extractSafeDirectSpatialRecord,
  INVALID_SPATIAL_DIRECT_INPUT,
  omitNullishDocumentedKeys,
  resolveDirectAliasGroup,
  SCHEMA_ALIASES,
} from "./query-analysis-direct-preprocess.js";

export const IMPORT_TABLE_ALIASES = [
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

export const IMPORT_SCHEMA_ALIASES = SCHEMA_ALIASES;

export const IMPORT_FORMAT_ALIASES = [
  "type",
  "sourceFormat",
  "inputFormat",
  "source_format",
  "input_format",
] as const;

export const IMPORT_DATA_ALIASES = [
  "geometry",
  "geom",
  "wkt",
  "geojson",
  "value",
  "input",
] as const;

export const IMPORT_GEOM_COL_ALIASES = [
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

export const IMPORT_SRID_ALIASES = ["epsg", "crs", "srs"] as const;

export const IMPORT_ADDITIONAL_DATA_ALIASES = [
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

const IMPORT_STRING_KEYS: readonly string[] = [
  "tableName",
  ...IMPORT_TABLE_ALIASES,
  "schema",
  ...IMPORT_SCHEMA_ALIASES,
  "format",
  ...IMPORT_FORMAT_ALIASES,
  "geometryColumn",
  ...IMPORT_GEOM_COL_ALIASES,
];

const IMPORT_SRID_KEYS: readonly string[] = ["srid", ...IMPORT_SRID_ALIASES];
const IMPORT_DATA_KEYS: readonly string[] = ["data", ...IMPORT_DATA_ALIASES];
const IMPORT_ADDITIONAL_DATA_KEYS: readonly string[] = [
  "additionalData",
  ...IMPORT_ADDITIONAL_DATA_ALIASES,
];

const ALL_SPATIAL_IMPORT_DIRECT_KEYS: readonly string[] = [
  ...IMPORT_STRING_KEYS,
  ...IMPORT_SRID_KEYS,
  ...IMPORT_DATA_KEYS,
  ...IMPORT_ADDITIONAL_DATA_KEYS,
];

/**
 * Infer `"wkt"` or `"geojson"` when `format` is omitted based on winning data alias,
 * GeoJSON object shape, `{`-prefixed JSON string, or WKT/EWKT prefix.
 */
export function inferSpatialImportFormat(
  rawDataVal: unknown,
  hadWktAlias: boolean,
  hadGeojsonAlias: boolean,
): "wkt" | "geojson" | undefined {
  if (hadWktAlias) {
    return "wkt";
  }
  if (hadGeojsonAlias || isPlainZeroArgObject(rawDataVal)) {
    return "geojson";
  }
  if (typeof rawDataVal === "string") {
    const trimmedData = rawDataVal.trim();
    const upperData = trimmedData.toUpperCase();
    if (trimmedData.startsWith("{")) {
      return "geojson";
    }
    if (
      /^SRID\b/i.test(trimmedData) ||
      upperData.startsWith("SRID=") ||
      VALID_WKT_TYPES.some((t) => upperData.startsWith(t))
    ) {
      return "wkt";
    }
  }
  return undefined;
}

/**
 * Parse a JSON object string for `additionalData` with 64-bit `BigInt` integer
 * preservation and prototype-pollution checks.
 */
export function parseSafeJsonAdditionalData(
  trimmed: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; unsafe: boolean } {
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return { ok: false, unsafe: false };
  }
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
        return { ok: false, unsafe: true };
      }
      return { ok: true, value: parsed };
    }
  } catch {
    // Let caller reject malformed JSON string
  }
  return { ok: false, unsafe: false };
}

/**
 * Parse Direct MCP `additionalData`: accepts `undefined`, clean plain zero-arg
 * records, or valid JSON object strings (with 64-bit `BigInt` preservation);
 * returns a structured result with explicit error messages for blank strings,
 * unsafe keys, malformed JSON, or non-plain objects without Symbol leaks.
 */
export function parseDirectAdditionalDataValue(
  val: unknown,
):
  | { ok: true; value: Record<string, unknown> | undefined }
  | { ok: false; message: string } {
  if (val === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") {
      return {
        ok: false,
        message: "Additional data cannot be empty or whitespace-only",
      };
    }
    const parsed = parseSafeJsonAdditionalData(trimmed);
    if (parsed.ok) {
      return { ok: true, value: parsed.value };
    }
    return {
      ok: false,
      message: parsed.unsafe
        ? "Additional data contains unsafe or forbidden keys"
        : "Invalid additionalData: expected a plain object or valid JSON object string",
    };
  }
  if (!isPlainZeroArgObject(val) || hasUnsafeColumnRecord(val)) {
    return {
      ok: false,
      message:
        "Invalid additionalData: expected a plain object with valid column values",
    };
  }
  return { ok: true, value: val };
}

/**
 * Direct MCP coercer for `additionalData`: accepts plain zero-arg records or valid
 * JSON object strings (with 64-bit `BigInt` preservation); rejects blank strings,
 * non-JSON strings, containers (`Map`/`Set`/`Array`), and unsafe keys.
 */
export function coerceDirectAdditionalData(val: unknown): unknown {
  const parsed = parseDirectAdditionalDataValue(val);
  return parsed.ok ? parsed.value : INVALID_SPATIAL_DIRECT_INPUT;
}

function hasInvalidDirectImportFields(clean: Record<string, unknown>): boolean {
  for (const key of IMPORT_STRING_KEYS) {
    if (Object.hasOwn(clean, key) && typeof clean[key] !== "string") {
      return true;
    }
  }
  for (const key of IMPORT_SRID_KEYS) {
    if (Object.hasOwn(clean, key)) {
      const coerced = coerceDirectSpatialNumber(clean[key]);
      if (
        coerced === INVALID_SPATIAL_DIRECT_INPUT ||
        typeof coerced !== "number" ||
        !Number.isFinite(coerced)
      ) {
        return true;
      }
    }
  }
  for (const key of IMPORT_DATA_KEYS) {
    if (Object.hasOwn(clean, key) && hasUnsafeDirectGeoDataInput(clean[key])) {
      return true;
    }
  }
  for (const key of IMPORT_ADDITIONAL_DATA_KEYS) {
    if (Object.hasOwn(clean, key)) {
      const val = clean[key];
      if (
        typeof val !== "string" &&
        (!isPlainZeroArgObject(val) || hasUnsafeColumnRecord(val))
      ) {
        return true;
      }
    }
  }
  return false;
}

function detectDirectDataAliasFlags(clean: Record<string, unknown>): {
  hadWktAlias: boolean;
  hadGeojsonAlias: boolean;
} {
  const hasCanonicalData =
    Object.hasOwn(clean, "data") && clean["data"] !== undefined;
  let winningDataAlias: string | undefined;
  if (!hasCanonicalData) {
    for (const alias of IMPORT_DATA_ALIASES) {
      if (Object.hasOwn(clean, alias) && clean[alias] !== undefined) {
        winningDataAlias = alias;
        break;
      }
    }
  }
  const isNonBlankData = (v: unknown): boolean =>
    v !== undefined && !(typeof v === "string" && v.trim() === "");
  return {
    hadWktAlias: winningDataAlias === "wkt" && isNonBlankData(clean["wkt"]),
    hadGeojsonAlias:
      winningDataAlias === "geojson" && isNonBlankData(clean["geojson"]),
  };
}

/**
 * Direct MCP preprocessor for `sqlite_spatialite_import` (strict plain object,
 * literal documented aliases, strict scalar/object types, no container unwrapping
 * or omitted-`tableName` derivation).
 */
export function preprocessSpatialImportDirectInput(rawVal: unknown): unknown {
  const safe = extractSafeDirectSpatialRecord(rawVal);
  if (!isRecord(safe)) {
    return safe;
  }

  const clean = omitNullishDocumentedKeys(safe, ALL_SPATIAL_IMPORT_DIRECT_KEYS);
  if (hasInvalidDirectImportFields(clean)) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  const { hadWktAlias, hadGeojsonAlias } = detectDirectDataAliasFlags(clean);

  resolveDirectAliasGroup(clean, "tableName", IMPORT_TABLE_ALIASES);
  resolveDirectAliasGroup(clean, "schema", IMPORT_SCHEMA_ALIASES);
  resolveDirectAliasGroup(clean, "format", IMPORT_FORMAT_ALIASES);
  resolveDirectAliasGroup(clean, "data", IMPORT_DATA_ALIASES);
  resolveDirectAliasGroup(clean, "geometryColumn", IMPORT_GEOM_COL_ALIASES);
  resolveDirectAliasGroup(clean, "srid", IMPORT_SRID_ALIASES);
  resolveDirectAliasGroup(clean, "additionalData", IMPORT_ADDITIONAL_DATA_ALIASES);

  if (clean["format"] === undefined) {
    const inferred = inferSpatialImportFormat(
      clean["data"],
      hadWktAlias,
      hadGeojsonAlias,
    );
    if (inferred !== undefined) {
      clean["format"] = inferred;
    }
  }

  return clean;
}
