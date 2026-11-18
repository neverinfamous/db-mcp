import { z } from "zod";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  AdditionalColumnItemSchema,
  coerceAdditionalColumns,
  coerceBoolean,
  coerceNumber,
  coerceSingleString,
} from "./schema-coercers.js";

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeKeysOrSymbols(obj: object): boolean {
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    return true;
  }
  return Object.getOwnPropertyNames(obj).some((key) =>
    UNSAFE_OBJECT_KEYS.has(key),
  );
}

function convertMapToPlainRecord(
  map: Map<unknown, unknown>,
): Record<string, unknown> | null {
  if (Object.getOwnPropertySymbols(map).length > 0) {
    return null;
  }
  const out: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const [k, v] of map.entries()) {
    if (typeof k !== "string" || k === "" || UNSAFE_OBJECT_KEYS.has(k)) {
      return null;
    }
    out[k] = v;
  }
  // Convert to regular Object.prototype record for Zod/resolveAliases compatibility
  return { ...out };
}

function normalizeRecordInput(val: unknown): Record<string, unknown> | null {
  if (val instanceof Map) {
    return convertMapToPlainRecord(val);
  }
  if (!isPlainObject(val) || hasUnsafeKeysOrSymbols(val)) {
    return null;
  }
  return { ...val };
}

function hasDirtyNestedContainers(val: unknown): boolean {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (val instanceof Map) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      return true;
    }
    for (const [k, v] of val.entries()) {
      if (
        typeof k !== "string" ||
        k === "" ||
        UNSAFE_OBJECT_KEYS.has(k) ||
        hasDirtyNestedContainers(v)
      ) {
        return true;
      }
    }
    return false;
  }
  if (val instanceof Set) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      return true;
    }
    return Array.from(val).some((item) => hasDirtyNestedContainers(item));
  }
  if (Array.isArray(val)) {
    if (hasUnsafeKeysOrSymbols(val)) {
      return true;
    }
    return val.some((item) => hasDirtyNestedContainers(item));
  }
  if (!isPlainObject(val) || hasUnsafeKeysOrSymbols(val)) {
    return true;
  }
  return Object.values(val).some((v) => hasDirtyNestedContainers(v));
}

function applyAliasMap(
  record: Record<string, unknown>,
  aliases: Record<string, string>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...record };
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (Object.prototype.hasOwnProperty.call(result, alias)) {
      if (result[canonical] === undefined) {
        result[canonical] = result[alias];
      }
      Reflect.deleteProperty(result, alias);
    }
  }
  return result;
}

const LOAD_SPATIALITE_ALIASES: Record<string, string> = {
  force: "forceReload",
  reload: "forceReload",
  reloadExtension: "forceReload",
  reload_extension: "forceReload",
};

const CREATE_SPATIAL_TABLE_ALIASES: Record<string, string> = {
  table: "tableName",
  tbl: "tableName",
  name: "tableName",
  geomColumn: "geometryColumn",
  column: "geometryColumn",
  col: "geometryColumn",
  geom: "geometryColumn",
  geometry: "geometryColumn",
  type: "geometryType",
  geomType: "geometryType",
  epsg: "srid",
  crs: "srid",
  srs: "srid",
  dim: "dimension",
  dims: "dimension",
  dimensions: "dimension",
  coordDimension: "dimension",
  columns: "additionalColumns",
  extraColumns: "additionalColumns",
  fields: "additionalColumns",
};

/**
 * Validate raw input before load handler alias normalization so non-plain objects,
 * dirty containers, and prototype-pollution keys fail with VALIDATION_ERROR.
 */
export function assertValidLoadSpatialiteRawInput(val: unknown): void {
  if (
    val === undefined ||
    val === null ||
    typeof val === "boolean" ||
    typeof val === "number" ||
    typeof val === "bigint" ||
    typeof val === "string"
  ) {
    return;
  }
  if (Array.isArray(val) || val instanceof Set) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      throw new ValidationError("Invalid symbol property in spatialite input");
    }
    const items = Array.from(val);
    if (items.length > 1) {
      throw new ValidationError(
        "Expected at most one item for spatialite load input",
      );
    }
    if (items.length === 1) {
      const first: unknown = items[0];
      if (Array.isArray(first) || first instanceof Set) {
        throw new ValidationError("Nested containers are not allowed");
      }
      assertValidLoadSpatialiteRawInput(first);
    }
    return;
  }
  if (val instanceof Map) {
    if (convertMapToPlainRecord(val) === null) {
      throw new ValidationError(
        "Invalid Map key or symbol property in spatialite input",
      );
    }
    return;
  }
  if (!isPlainObject(val) || hasUnsafeKeysOrSymbols(val)) {
    throw new ValidationError(
      "Expected a plain JSON object for spatialite input",
    );
  }
}

export function preprocessLoadSpatialiteInput(val: unknown): unknown {
  if (val === undefined || val === null) {
    return {};
  }
  if (
    typeof val === "boolean" ||
    typeof val === "number" ||
    typeof val === "bigint" ||
    typeof val === "string"
  ) {
    return { forceReload: val };
  }
  if (Array.isArray(val) || val instanceof Set) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      return null;
    }
    const items = Array.from(val);
    if (items.length === 0) {
      return {};
    }
    if (items.length === 1) {
      const first: unknown = items[0];
      if (Array.isArray(first) || first instanceof Set) {
        return null;
      }
      if (typeof first === "object" && first !== null) {
        return preprocessLoadSpatialiteInput(first);
      }
      return { forceReload: first };
    }
    return null;
  }
  const normalized = normalizeRecordInput(val);
  if (normalized === null) {
    return null;
  }
  return applyAliasMap(normalized, LOAD_SPATIALITE_ALIASES);
}

export function preprocessCreateSpatialTableInput(val: unknown): unknown {
  if (val === undefined || val === null) {
    return {};
  }
  const normalized = normalizeRecordInput(val);
  if (normalized === null) {
    return null;
  }
  const aliased = applyAliasMap(normalized, CREATE_SPATIAL_TABLE_ALIASES);
  if (
    aliased["additionalColumns"] !== undefined &&
    aliased["additionalColumns"] !== null &&
    typeof aliased["additionalColumns"] === "object" &&
    hasDirtyNestedContainers(aliased["additionalColumns"])
  ) {
    return null;
  }
  const schemaAliasKeys = ["schema", "database", "db", "alias"] as const;
  const rawSchema =
    aliased["schema"] ??
    aliased["database"] ??
    aliased["db"] ??
    aliased["alias"];
  if (typeof rawSchema === "string") {
    const trimmedSchema = rawSchema.trim();
    if (
      trimmedSchema !== "" &&
      typeof aliased["tableName"] === "string" &&
      !aliased["tableName"].includes(".")
    ) {
      aliased["tableName"] = `${trimmedSchema}.${aliased["tableName"].trim()}`;
    }
  }
  const hasInvalidSchemaType = schemaAliasKeys.some(
    (k) =>
      aliased[k] !== undefined &&
      aliased[k] !== null &&
      typeof aliased[k] !== "string",
  );
  if (!hasInvalidSchemaType) {
    for (const k of schemaAliasKeys) {
      Reflect.deleteProperty(aliased, k);
    }
  }
  return aliased;
}

const optBool = (desc: string): z.ZodType<boolean | undefined> =>
  z.preprocess(nullToUndefined, z.boolean().optional()).describe(desc);

const optStr = (desc: string): z.ZodType<string | undefined> =>
  z.preprocess(nullToUndefined, z.string().optional()).describe(desc);

const optInt = (desc: string): z.ZodType<number | undefined> =>
  z.preprocess(nullToUndefined, z.number().int().optional()).describe(desc);

const AdditionalColumnRegistrationSchema = z
  .object({
    name: optStr("Column name"),
    column: optStr("Alias for name"),
    col: optStr("Alias for name"),
    columnName: optStr("Alias for name"),
    type: optStr("SQLite column type (default: TEXT)"),
    dataType: optStr("Alias for type"),
    dtype: optStr("Alias for type"),
  })
  .strict();

const optCols = (
  desc: string,
): z.ZodType<z.infer<typeof AdditionalColumnRegistrationSchema>[] | undefined> =>
  z
    .preprocess(
      nullToUndefined,
      z.array(AdditionalColumnRegistrationSchema).optional(),
    )
    .describe(desc);

/**
 * [INVARIANT] Dual-Schema MCP Registration Rule:
 * Exported registration schemas MUST remain pure top-level `.strict()` ZodObjects
 * without top-level `z.preprocess`, `.transform`, or field-level `.default(...)` so
 * `tools/list` preserves JSON Schema types, descriptions, and `additionalProperties: false`
 * without clobbering aliases or omitted-column detection prior to handler execution.
 */
export const LoadSpatialiteSchema = z
  .object({
    forceReload: optBool("Force reload if already loaded (default: false)"),
    force: optBool("Alias for forceReload"),
    reload: optBool("Alias for forceReload"),
    reloadExtension: optBool("Alias for forceReload"),
    reload_extension: optBool("Alias for forceReload"),
  })
  .strict();

export const LoadSpatialiteValidationSchema = z.preprocess(
  preprocessLoadSpatialiteInput,
  z
    .object({
      forceReload: z.preprocess(
        coerceBoolean,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("Force reload if already loaded"),
      ),
    })
    .strict(),
);

export const CreateSpatialTableSchema = z
  .object({
    tableName: optStr("Name of the spatial table to create"),
    table: optStr("Alias for tableName"),
    tbl: optStr("Alias for tableName"),
    name: optStr("Alias for tableName"),
    schema: optStr(
      "Optional database schema qualifier (only 'main' is supported)",
    ),
    database: optStr("Alias for schema"),
    db: optStr("Alias for schema"),
    alias: optStr("Alias for schema"),
    geometryColumn: optStr("Name of the geometry column (default: geom)"),
    geomColumn: optStr("Alias for geometryColumn"),
    column: optStr("Alias for geometryColumn"),
    col: optStr("Alias for geometryColumn"),
    geom: optStr("Alias for geometryColumn"),
    geometry: optStr("Alias for geometryColumn"),
    geometryType: optStr(
      "Type of geometry to store (default: POINT; e.g., POINT, LINESTRING, POLYGON, MULTIPOINT, MULTILINESTRING, MULTIPOLYGON, GEOMETRY, GEOMETRYCOLLECTION)",
    ),
    type: optStr("Alias for geometryType"),
    geomType: optStr("Alias for geometryType"),
    srid: optInt(
      "Spatial Reference System ID (default: 4326 for WGS84; range -1 to 9999999)",
    ),
    epsg: optInt("Alias for srid"),
    crs: optInt("Alias for srid"),
    srs: optInt("Alias for srid"),
    dimension: optStr(
      "Coordinate dimension (default: XY; options: XY, XYZ, XYM, XYZM, 2D, 3D)",
    ),
    dim: optStr("Alias for dimension"),
    dims: optStr("Alias for dimension"),
    dimensions: optStr("Alias for dimension"),
    coordDimension: optStr("Alias for dimension"),
    additionalColumns: optCols("Additional non-spatial columns (default: [])"),
    columns: optCols("Alias for additionalColumns"),
    extraColumns: optCols("Alias for additionalColumns"),
    fields: optCols("Alias for additionalColumns"),
  })
  .strict();

export const CreateSpatialTableValidationSchema = z.preprocess(
  preprocessCreateSpatialTableInput,
  z
    .object({
      tableName: z.string().describe("Name of the spatial table to create"),
      geometryColumn: z.preprocess(
        coerceSingleString,
        z
          .string()
          .optional()
          .default("geom")
          .describe("Name of the geometry column"),
      ),
      geometryType: z.preprocess(
        coerceSingleString,
        z
          .string()
          .optional()
          .default("POINT")
          .describe(
            "Type of geometry to store (e.g., POINT, LINESTRING, POLYGON, MULTIPOINT, MULTILINESTRING, MULTIPOLYGON, GEOMETRY)",
          ),
      ),
      srid: z.preprocess(
        coerceNumber,
        z
          .number()
          .int()
          .min(-1)
          .max(9999999)
          .optional()
          .default(4326)
          .describe("Spatial Reference System ID (4326 for WGS84)"),
      ),
      dimension: z.preprocess(
        coerceSingleString,
        z
          .string()
          .optional()
          .default("XY")
          .describe("Coordinate dimension (XY, XYZ, XYM, XYZM, 2D, 3D)"),
      ),
      additionalColumns: z.preprocess(
        coerceAdditionalColumns,
        z
          .array(AdditionalColumnItemSchema)
          .optional()
          .default([])
          .describe("Additional non-spatial columns"),
      ),
    })
    .strict(),
);

export function normalizeSpatialTableObjectInput(
  val: unknown,
): Record<string, unknown> {
  if (val === undefined || val === null) {
    return {};
  }
  const normalized = normalizeRecordInput(val);
  if (normalized === null || !isRecord(normalized)) {
    throw new ValidationError(
      "Expected a plain JSON object for spatial table input",
    );
  }
  return normalized;
}
