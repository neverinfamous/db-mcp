import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  forwardZodIssues,
} from "../../../../utils/zod-helpers.js";
import { INVALID_CORE_QUERY_INPUT } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  parseDirectAdditionalDataValue,
  preprocessSpatialImportDirectInput,
} from "./import-direct-preprocess.js";
import { unwrapCleanSingleCollection } from "./import-guards.js";
import {
  coerceAdditionalData,
  preprocessSpatialImportInput,
} from "./import-preprocess.js";
import { directSpatialOptionalNumber } from "./index-transform-direct-preprocess.js";
import {
  directSpatialNullToUndefined,
  INVALID_SPATIAL_DIRECT_INPUT,
} from "./query-analysis-direct-preprocess.js";
import {
  coerceNumber,
  coerceOptionalString,
  coerceSingleString,
} from "./schema-coercers.js";

const optStr = (desc: string): z.ZodType<string | undefined> =>
  z.preprocess(directSpatialNullToUndefined, z.string().optional()).describe(desc);

const optNum = (desc: string): z.ZodType<number | undefined> =>
  z.preprocess(directSpatialOptionalNumber, z.number().optional()).describe(desc);

const optGeom = (
  desc: string,
): z.ZodType<string | Record<string, unknown> | undefined> =>
  z
    .preprocess(
      directSpatialNullToUndefined,
      z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    )
    .describe(desc);

const optAdditionalData = (
  desc: string,
): z.ZodType<Record<string, unknown> | string | undefined> =>
  z
    .preprocess(
      directSpatialNullToUndefined,
      z.union([z.record(z.string(), z.unknown()), z.string()]).optional(),
    )
    .describe(desc);

const NonBlankDirectString = z.string().refine((val) => val.trim().length > 0, {
  message: "Identifier cannot be empty or whitespace-only",
});

const NonBlankDirectFormatString = z
  .string()
  .refine((val) => val.trim().length > 0, {
    message: "Format cannot be empty or whitespace-only",
  });

const NonBlankDirectGeometryString = z
  .string()
  .refine((val) => val.trim().length > 0, {
    message: "Geometry data cannot be empty or whitespace-only",
  });

const NonBlankOptionalDirectString = NonBlankDirectString.optional();

const PlainGeoJsonObjectSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (val) =>
      Object.prototype.toString.call(val) === "[object Object]" &&
      !Buffer.isBuffer(val) &&
      !ArrayBuffer.isView(val),
    { error: "Expected WKT/GeoJSON string or plain GeoJSON object" },
  );

const DirectAdditionalDataSchema = z
  .unknown()
  .transform((val, ctx): Record<string, unknown> | undefined => {
    const parsed = parseDirectAdditionalDataValue(val);
    if (!parsed.ok) {
      ctx.addIssue({
        code: "custom",
        message: parsed.message,
      });
      return z.NEVER;
    }
    return parsed.value;
  });

const CodeModeDataSchema = z
  .unknown()
  .transform((val, ctx): string | Record<string, unknown> => {
    const unwrapped = unwrapCleanSingleCollection(val);
    if (!unwrapped.ok) {
      ctx.addIssue({
        code: "custom",
        message: "Invalid geometry data container",
      });
      return z.NEVER;
    }
    const parsed = z
      .union([z.string(), PlainGeoJsonObjectSchema])
      .safeParse(unwrapped.value);
    if (!parsed.success) {
      return forwardZodIssues(parsed.error.issues, ctx);
    }
    return parsed.data;
  });

const CodeModeAdditionalDataSchema = z
  .unknown()
  .transform((val, ctx): Record<string, unknown> | undefined => {
    const coerced = coerceAdditionalData(val);
    if (coerced === INVALID_CORE_QUERY_INPUT) {
      ctx.addIssue({
        code: "custom",
        message:
          "Invalid additionalData: expected a plain object, Map, or valid JSON object string",
      });
      return z.NEVER;
    }
    const parsed = z.record(z.string(), z.unknown()).optional().safeParse(coerced);
    if (!parsed.success) {
      return forwardZodIssues(parsed.error.issues, ctx);
    }
    return parsed.data;
  });

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_import`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors,
 * required fields, or strict integer/range bounds so `tools/list` preserves
 * descriptions/types while `{}` and domain errors reach handler validation.
 */
export const SpatialImportSchema = z
  .object({
    tableName: optStr(
      "Target table name (required unless provided via an alias or qualified geometryColumn)",
    ),
    table: optStr("Alias for tableName"),
    tbl: optStr("Alias for tableName"),
    name: optStr("Alias for tableName"),
    sourceTable: optStr("Alias for tableName"),
    targetTable: optStr("Alias for tableName"),
    target: optStr("Alias for tableName"),
    table_name: optStr("Alias for tableName"),
    source_table: optStr("Alias for tableName"),
    target_table: optStr("Alias for tableName"),
    schema: optStr(
      "Optional database schema qualifier (e.g., main, temp, or attached database alias)",
    ),
    database: optStr("Alias for schema"),
    db: optStr("Alias for schema"),
    alias: optStr("Alias for schema"),
    format: optStr(
      "Input format: wkt or geojson (auto-inferred from data or wkt/geojson alias when omitted)",
    ),
    type: optStr("Alias for format"),
    sourceFormat: optStr("Alias for format"),
    inputFormat: optStr("Alias for format"),
    source_format: optStr("Alias for format"),
    input_format: optStr("Alias for format"),
    data: optGeom(
      "Geometry data (WKT/EWKT string, GeoJSON string, or GeoJSON object; required unless provided via an alias)",
    ),
    geometry: optGeom("Alias for data"),
    geom: optGeom("Alias for data"),
    wkt: optGeom("Alias for data (also implies format: wkt)"),
    geojson: optGeom("Alias for data (also implies format: geojson)"),
    value: optGeom("Alias for data"),
    input: optGeom("Alias for data"),
    geometryColumn: optStr(
      "Name of the geometry column to insert into (auto-detected if table has one spatial column, otherwise default: geom)",
    ),
    geomColumn: optStr("Alias for geometryColumn"),
    geomCol: optStr("Alias for geometryColumn"),
    column: optStr("Alias for geometryColumn"),
    col: optStr("Alias for geometryColumn"),
    columnName: optStr("Alias for geometryColumn"),
    colName: optStr("Alias for geometryColumn"),
    geometry_column: optStr("Alias for geometryColumn"),
    geom_column: optStr("Alias for geometryColumn"),
    column_name: optStr("Alias for geometryColumn"),
    col_name: optStr("Alias for geometryColumn"),
    srid: optNum("SRID of input data (range: -1 to 9999999; default: 4326)"),
    epsg: optNum("Alias for srid"),
    crs: optNum("Alias for srid"),
    srs: optNum("Alias for srid"),
    additionalData: optAdditionalData(
      "Additional column values as an object or JSON string",
    ),
    properties: optAdditionalData("Alias for additionalData"),
    attributes: optAdditionalData("Alias for additionalData"),
    values: optAdditionalData("Alias for additionalData"),
    extra: optAdditionalData("Alias for additionalData"),
    extraData: optAdditionalData("Alias for additionalData"),
    additionalColumns: optAdditionalData("Alias for additionalData"),
    otherColumns: optAdditionalData("Alias for additionalData"),
    additional_data: optAdditionalData("Alias for additionalData"),
    extra_data: optAdditionalData("Alias for additionalData"),
    additional_columns: optAdditionalData("Alias for additionalData"),
    other_columns: optAdditionalData("Alias for additionalData"),
  })
  .strict();

const SpatialImportDirectPostSchema = z
  .object({
    tableName: NonBlankDirectString,
    schema: NonBlankOptionalDirectString,
    format: NonBlankDirectFormatString,
    data: z.union([NonBlankDirectGeometryString, PlainGeoJsonObjectSchema]),
    geometryColumn: NonBlankOptionalDirectString,
    srid: z.number().int().min(-1).max(9999999).optional(),
    additionalData: DirectAdditionalDataSchema.optional(),
  })
  .strict();

export const SpatialImportValidationSchema = buildValidatedPreprocessSchema(
  preprocessSpatialImportDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  SpatialImportDirectPostSchema,
);

const SpatialImportPostPreprocessSchema = z
  .object({
    tableName: z.string(),
    schema: z.preprocess(coerceSingleString, z.string().optional()),
    format: z.string(),
    data: CodeModeDataSchema,
    geometryColumn: z.preprocess(coerceOptionalString, z.string().optional()),
    srid: z.preprocess(
      coerceNumber,
      z.number().int().min(-1).max(9999999).optional(),
    ),
    additionalData: CodeModeAdditionalDataSchema.optional(),
  })
  .strict();

export const SpatialImportCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSpatialImportInput,
    INVALID_CORE_QUERY_INPUT,
    SpatialImportPostPreprocessSchema,
  );
