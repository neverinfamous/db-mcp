import { z } from "zod";
import { INVALID_CORE_QUERY_INPUT } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  coerceGeometryData,
  coerceNumber,
  coerceOptionalString,
  coerceSingleString,
} from "./schema-coercers.js";
import {
  INVALID_SPATIAL_DIRECT_INPUT,
  directSpatialNullToUndefined,
} from "./query-analysis-direct-preprocess.js";
import {
  coerceDirectGeometryData,
  coerceDirectOptionalGeometryData,
  directSpatialOptionalNumber,
  preprocessGeometryTransformDirectInput,
  preprocessSpatialIndexDirectInput,
} from "./index-transform-direct-preprocess.js";
import {
  coerceOptionalGeometryData,
  preprocessGeometryTransformInput,
  preprocessSpatialIndexInput,
} from "./index-transform-preprocess.js";

const optStr = (desc: string): z.ZodType<string | undefined> =>
  z.preprocess(directSpatialNullToUndefined, z.string().optional()).describe(desc);

const NonBlankDirectString = z.string().refine((val) => val.trim().length > 0, {
  message: "Identifier cannot be empty or whitespace-only",
});

const NonBlankOptionalDirectString = z.preprocess(
  directSpatialNullToUndefined,
  NonBlankDirectString.optional(),
);

const optGeom = (
  desc: string,
): z.ZodType<string | Record<string, unknown> | undefined> =>
  z
    .preprocess(
      directSpatialNullToUndefined,
      z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    )
    .describe(desc);

const OptionalDirectNumber = z.preprocess(
  directSpatialOptionalNumber,
  z.number().optional(),
);

const optNum = (desc: string): z.ZodType<number | undefined> =>
  OptionalDirectNumber.describe(desc);

function buildValidatedPreprocessSchema<TSchema extends z.ZodType>(
  preprocessFn: (raw: unknown) => unknown,
  invalidSentinel: symbol,
  postSchema: TSchema,
): z.ZodType<z.output<TSchema>> {
  return z
    .unknown()
    .transform((raw, ctx): z.output<TSchema> => {
      const preprocessed = preprocessFn(raw);
      if (preprocessed === invalidSentinel) {
        ctx.addIssue({
          code: "custom",
          message:
            "Invalid parameters: expected a plain object with valid parameter values",
        });
        return z.NEVER;
      }
      const parsed = postSchema.safeParse(preprocessed);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: "custom",
            path: issue.path,
            message: issue.message,
          });
        }
        return z.NEVER;
      }
      return parsed.data;
    });
}

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_index`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors or
 * required fields so `tools/list` preserves descriptions/types while routing
 * `{}` and alias keys cleanly to handler-level validation.
 */
export const SpatialIndexSchema = z
  .object({
    tableName: optStr(
      "Name of the spatial table (required unless provided via an alias)",
    ),
    table: optStr("Alias for tableName"),
    tbl: optStr("Alias for tableName"),
    sourceTable: optStr("Alias for tableName"),
    name: optStr("Alias for tableName"),
    table_name: optStr("Alias for tableName"),
    source_table: optStr("Alias for tableName"),
    geometryColumn: optStr(
      "Geometry column name (auto-detected if table has one spatial column, otherwise default: geom)",
    ),
    geomColumn: optStr("Alias for geometryColumn"),
    column: optStr("Alias for geometryColumn"),
    col: optStr("Alias for geometryColumn"),
    geom: optStr("Alias for geometryColumn"),
    geometry: optStr("Alias for geometryColumn"),
    columnName: optStr("Alias for geometryColumn"),
    colName: optStr("Alias for geometryColumn"),
    geometry_column: optStr("Alias for geometryColumn"),
    geom_column: optStr("Alias for geometryColumn"),
    column_name: optStr("Alias for geometryColumn"),
    action: optStr("Action to perform: create, drop, check (default: create)"),
    operation: optStr("Alias for action"),
    op: optStr("Alias for action"),
    act: optStr("Alias for action"),
    mode: optStr("Alias for action"),
    type: optStr("Alias for action"),
    schema: optStr(
      "Optional database schema qualifier (only 'main' is supported)",
    ),
    database: optStr("Alias for schema"),
    db: optStr("Alias for schema"),
    alias: optStr("Alias for schema"),
  })
  .strict();

const SpatialIndexDirectPostSchema = z
  .object({
    tableName: NonBlankDirectString,
    geometryColumn: NonBlankOptionalDirectString,
    action: NonBlankOptionalDirectString,
    schema: NonBlankOptionalDirectString,
  })
  .strict();

export const SpatialIndexValidationSchema = buildValidatedPreprocessSchema(
  preprocessSpatialIndexDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  SpatialIndexDirectPostSchema,
);

const SpatialIndexCodeModePostSchema = z
  .object({
    tableName: z.string(),
    geometryColumn: z.preprocess(coerceOptionalString, z.string().optional()),
    action: z.preprocess(coerceOptionalString, z.string().optional()),
    schema: z.preprocess(coerceSingleString, z.string().optional()),
  })
  .strict();

export const SpatialIndexCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSpatialIndexInput,
    INVALID_CORE_QUERY_INPUT,
    SpatialIndexCodeModePostSchema,
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_transform`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors,
 * required fields, or strict range bounds so `{}` and domain/range errors
 * reach the handler and emit structured `VALIDATION_ERROR` payloads.
 */
export const GeometryTransformSchema = z
  .object({
    operation: optStr(
      "Geometry operation: buffer, intersection, union, difference, centroid, envelope, simplify (required unless provided via an alias)",
    ),
    op: optStr("Alias for operation"),
    type: optStr("Alias for operation"),
    action: optStr("Alias for operation"),
    mode: optStr("Alias for operation"),
    geometry1: optGeom(
      "First geometry (WKT, EWKT, or GeoJSON; required unless provided via an alias)",
    ),
    geometry: optGeom("Alias for geometry1"),
    geom: optGeom("Alias for geometry1"),
    geom1: optGeom("Alias for geometry1"),
    wkt: optGeom("Alias for geometry1"),
    wkt1: optGeom("Alias for geometry1"),
    geojson: optGeom("Alias for geometry1"),
    geojson1: optGeom("Alias for geometry1"),
    geometry_1: optGeom("Alias for geometry1"),
    wkt_1: optGeom("Alias for geometry1"),
    geojson_1: optGeom("Alias for geometry1"),
    geometry2: optGeom(
      "Second geometry for binary operations (intersection, union, difference)",
    ),
    geom2: optGeom("Alias for geometry2"),
    wkt2: optGeom("Alias for geometry2"),
    geojson2: optGeom("Alias for geometry2"),
    other: optGeom("Alias for geometry2"),
    target: optGeom("Alias for geometry2"),
    otherGeometry: optGeom("Alias for geometry2"),
    targetGeometry: optGeom("Alias for geometry2"),
    geometry_2: optGeom("Alias for geometry2"),
    wkt_2: optGeom("Alias for geometry2"),
    geojson_2: optGeom("Alias for geometry2"),
    other_geometry: optGeom("Alias for geometry2"),
    target_geometry: optGeom("Alias for geometry2"),
    distance: optNum("Distance for buffer or simplify tolerance (default: 0.001)"),
    radius: optNum("Alias for distance"),
    width: optNum("Alias for distance"),
    tolerance: optNum(
      "Alias for distance (or buffer simplifyTolerance when distance/radius/width is also given)",
    ),
    srid: optNum("SRID for geometry (range: -1 to 9999999; default: 4326)"),
    epsg: optNum("Alias for srid"),
    crs: optNum("Alias for srid"),
    srs: optNum("Alias for srid"),
    simplifyTolerance: optNum(
      "For buffer or simplify operations: ST_Simplify tolerance to reduce vertices (0 disables buffer auto-simplification)",
    ),
    simplify: optNum("Alias for simplifyTolerance"),
    simplify_tolerance: optNum("Alias for simplifyTolerance"),
  })
  .strict();

const GeometryTransformDirectPostSchema = z
  .object({
    operation: z.string(),
    geometry1: z.preprocess(
      coerceDirectGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters"),
    ),
    geometry2: z.preprocess(
      coerceDirectOptionalGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .refine((val) => val.trim().length > 0, {
          message: "Geometry cannot be empty or whitespace-only",
        })
        .optional(),
    ),
    distance: OptionalDirectNumber,
    srid: z.preprocess(
      directSpatialOptionalNumber,
      z.number().int().min(-1).max(9999999).optional(),
    ),
    simplifyTolerance: OptionalDirectNumber,
  })
  .strict();

export const GeometryTransformValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGeometryTransformDirectInput,
    INVALID_SPATIAL_DIRECT_INPUT,
    GeometryTransformDirectPostSchema,
  );

const GeometryTransformCodeModePostSchema = z
  .object({
    operation: z.string(),
    geometry1: z.preprocess(
      coerceGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters"),
    ),
    geometry2: z.preprocess(
      coerceOptionalGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .optional(),
    ),
    distance: z.preprocess(coerceNumber, z.number().optional()),
    srid: z.preprocess(
      coerceNumber,
      z.number().int().min(-1).max(9999999).optional(),
    ),
    simplifyTolerance: z.preprocess(coerceNumber, z.number().optional()),
  })
  .strict();

export const GeometryTransformCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGeometryTransformInput,
    INVALID_CORE_QUERY_INPUT,
    GeometryTransformCodeModePostSchema,
  );
