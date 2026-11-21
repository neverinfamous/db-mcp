import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  forwardZodIssues,
} from "../../../../utils/zod-helpers.js";
import { directSpatialOptionalNumber } from "./index-transform-direct-preprocess.js";
import {
  preprocessCreateSpatialTableDirectInput,
  preprocessLoadSpatialiteDirectInput,
} from "./load-create-direct-preprocess.js";
import {
  preprocessCreateSpatialTableInput,
  preprocessLoadSpatialiteInput,
} from "./load-create-preprocess.js";
import {
  directSpatialNullToUndefined,
  INVALID_SPATIAL_DIRECT_INPUT,
} from "./query-analysis-direct-preprocess.js";
import {
  AdditionalColumnItemSchema,
  coerceAdditionalColumns,
  coerceBoolean,
  coerceNumber,
  coerceSingleString,
} from "./schema-coercers.js";

const optBool = (desc: string): z.ZodType<boolean | undefined> =>
  z
    .preprocess(directSpatialNullToUndefined, z.boolean().optional())
    .describe(desc);

const optStr = (desc: string): z.ZodType<string | undefined> =>
  z
    .preprocess(directSpatialNullToUndefined, z.string().optional())
    .describe(desc);

const optNum = (desc: string): z.ZodType<number | undefined> =>
  z
    .preprocess(directSpatialOptionalNumber, z.number().optional())
    .describe(desc);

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
      directSpatialNullToUndefined,
      z.array(AdditionalColumnRegistrationSchema).optional(),
    )
    .describe(desc);

const NonBlankDirectString = z
  .string()
  .refine((val) => val.trim().length > 0, {
    message: "Identifier cannot be empty or whitespace-only",
  });

const AdditionalColumnDirectItemSchema = z
  .object({
    name: NonBlankDirectString.describe("Column name"),
    type: NonBlankDirectString.optional()
      .default("TEXT")
      .describe("Column data type"),
  })
  .strict();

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

const LoadSpatialiteDirectPostSchema = z
  .object({
    forceReload: z
      .boolean()
      .optional()
      .default(false)
      .describe("Force reload if already loaded"),
  })
  .strict();

export const LoadSpatialiteValidationSchema = buildValidatedPreprocessSchema(
  preprocessLoadSpatialiteDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  LoadSpatialiteDirectPostSchema,
  "Invalid parameters: expected a clean plain object with valid spatialite_load parameters",
);

const LoadSpatialiteCodeModePostSchema = z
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
  .strict();

export const LoadSpatialiteCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessLoadSpatialiteInput,
    INVALID_SPATIAL_DIRECT_INPUT,
    LoadSpatialiteCodeModePostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_load parameters",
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
    srid: optNum(
      "Spatial Reference System ID (default: 4326 for WGS84; range -1 to 9999999)",
    ),
    epsg: optNum("Alias for srid"),
    crs: optNum("Alias for srid"),
    srs: optNum("Alias for srid"),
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

const CreateSpatialTableDirectPostSchema = z
  .object({
    tableName: NonBlankDirectString.describe(
      "Name of the spatial table to create",
    ),
    schema: NonBlankDirectString.optional().describe(
      "Optional database schema qualifier",
    ),
    geometryColumn: NonBlankDirectString.optional()
      .default("geom")
      .describe("Name of the geometry column"),
    geometryType: NonBlankDirectString.optional()
      .default("POINT")
      .describe(
        "Type of geometry to store (e.g., POINT, LINESTRING, POLYGON, MULTIPOINT, MULTILINESTRING, MULTIPOLYGON, GEOMETRY)",
      ),
    srid: z
      .number()
      .int()
      .min(-1)
      .max(9999999)
      .optional()
      .default(4326)
      .describe("Spatial Reference System ID (4326 for WGS84)"),
    dimension: NonBlankDirectString.optional()
      .default("XY")
      .describe("Coordinate dimension (XY, XYZ, XYM, XYZM, 2D, 3D)"),
    additionalColumns: z
      .array(AdditionalColumnDirectItemSchema)
      .optional()
      .default([])
      .describe("Additional non-spatial columns"),
  })
  .strict();

export const CreateSpatialTableValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateSpatialTableDirectInput,
    INVALID_SPATIAL_DIRECT_INPUT,
    CreateSpatialTableDirectPostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_create_table parameters",
  );

const CodeModeAdditionalColumnsSchema = z
  .unknown()
  .transform((val, ctx): z.infer<typeof AdditionalColumnItemSchema>[] => {
    const coerced = coerceAdditionalColumns(val);
    if (coerced === INVALID_SPATIAL_DIRECT_INPUT) {
      ctx.addIssue({
        code: "custom",
        message:
          "Invalid additionalColumns: contains forbidden keys or unsafe structure",
      });
      return z.NEVER;
    }
    const parsed = z
      .array(AdditionalColumnItemSchema)
      .optional()
      .default([])
      .safeParse(coerced);
    if (!parsed.success) {
      return forwardZodIssues(parsed.error.issues, ctx);
    }
    return parsed.data;
  });

const CreateSpatialTableCodeModePostSchema = z
  .object({
    tableName: z.string().describe("Name of the spatial table to create"),
    schema: z
      .string()
      .optional()
      .describe("Optional database schema qualifier"),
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
    additionalColumns: CodeModeAdditionalColumnsSchema.optional()
      .default([])
      .describe("Additional non-spatial columns"),
  })
  .strict();

export const CreateSpatialTableCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCreateSpatialTableInput,
    INVALID_SPATIAL_DIRECT_INPUT,
    CreateSpatialTableCodeModePostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_create_table parameters",
  );
