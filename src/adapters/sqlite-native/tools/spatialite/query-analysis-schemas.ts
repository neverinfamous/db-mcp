import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_CORE_QUERY_INPUT,
  nullToUndefined,
} from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceOptionalString,
} from "./schema-coercers.js";
import {
  INVALID_SPATIAL_DIRECT_INPUT,
  coerceDirectSpatialNumber,
  coerceDirectSpatialParams,
  directSpatialNullToUndefined,
  directSpatialRegistrationNumber,
  preprocessSpatialAnalysisDirectInput,
  preprocessSpatialQueryDirectInput,
} from "./query-analysis-direct-preprocess.js";
import {
  coerceSpatialBindParams,
  preprocessSpatialAnalysisInput,
  preprocessSpatialQueryInput,
} from "./query-analysis-preprocess.js";

const OptionalDirectSpatialString = z.preprocess(
  directSpatialNullToUndefined,
  z.string().optional(),
);

const NonBlankOptionalDirectSpatialString = z.preprocess(
  directSpatialNullToUndefined,
  z
    .string()
    .refine((val) => val.trim().length > 0, {
      message: "Identifier cannot be empty or whitespace-only",
    })
    .optional(),
);

const OptionalDirectSpatialRegistrationParams = z.preprocess(
  directSpatialNullToUndefined,
  z
    .union([
      z.array(z.unknown()),
      z
        .record(z.string(), z.unknown())
        .refine((val) => isPlainZeroArgObject(val), {
          message: "params must be an array or plain object",
        }),
    ])
    .optional(),
);

const OptionalDirectSpatialParams = buildValidatedPreprocessSchema(
  coerceDirectSpatialParams,
  INVALID_SPATIAL_DIRECT_INPUT,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
  "Invalid params: expected an array or plain object of bindable SQLite values",
).optional();

const DirectSpatialLimitNumber = z
  .number()
  .int()
  .nonnegative()
  .refine((n) => Number.isSafeInteger(n), {
    message: "limit must be a safe integer",
  });

const OptionalDirectSpatialRegistrationLimit = z.preprocess(
  directSpatialRegistrationNumber,
  z.number().int().optional(),
);

const OptionalDirectSpatialLimit = buildValidatedPreprocessSchema(
  coerceDirectSpatialNumber,
  INVALID_SPATIAL_DIRECT_INPUT,
  DirectSpatialLimitNumber.optional(),
  "Invalid limit: expected a non-negative safe integer",
).optional();

const DirectSpatialLimitWithDefault = buildValidatedPreprocessSchema(
  coerceDirectSpatialNumber,
  INVALID_SPATIAL_DIRECT_INPUT,
  DirectSpatialLimitNumber.optional().default(100),
  "Invalid limit: expected a non-negative safe integer",
)
  .optional()
  .default(100);

const OptionalDirectSpatialBool = z.preprocess(
  directSpatialNullToUndefined,
  z.boolean().optional(),
);

const OptionalSpatialString = z.preprocess(nullToUndefined, z.string().optional());

const OptionalSpatialCoercedString = z.preprocess(
  coerceOptionalString,
  z.string().optional(),
);

const OptionalSpatialParams = buildValidatedPreprocessSchema(
  coerceSpatialBindParams,
  INVALID_CORE_QUERY_INPUT,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
  "Invalid params: expected an array, plain object, Set, Map, or JSON string of bindable SQLite values",
).optional();

const OptionalSpatialLimit = z.preprocess(
  coerceNumber,
  z
    .number()
    .int()
    .nonnegative()
    .refine((n) => Number.isSafeInteger(n), {
      message: "limit must be a safe integer",
    })
    .optional(),
);

const OptionalSpatialBool = z.preprocess(coerceBoolean, z.boolean().optional());

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_query`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors or top-level
 * `z.preprocess`, preserving JSON Schema metadata in `tools/list` while accepting
 * empty `{}` and documented aliases for handler-level validation without Code Mode coercions.
 */
export const SpatialQuerySchema = z
  .object({
    query: OptionalDirectSpatialString.describe(
      "Spatial SQL query using SpatiaLite functions (required unless provided via an alias)",
    ),
    sql: OptionalDirectSpatialString.describe("Alias for query"),
    statement: OptionalDirectSpatialString.describe("Alias for query"),
    q: OptionalDirectSpatialString.describe("Alias for query"),
    sqlQuery: OptionalDirectSpatialString.describe("Alias for query"),
    sql_query: OptionalDirectSpatialString.describe("Alias for query"),
    params: OptionalDirectSpatialRegistrationParams.describe(
      "Query parameters (array or object)",
    ),
    parameters:
      OptionalDirectSpatialRegistrationParams.describe("Alias for params"),
    values:
      OptionalDirectSpatialRegistrationParams.describe("Alias for params"),
    args: OptionalDirectSpatialRegistrationParams.describe("Alias for params"),
    queryParams:
      OptionalDirectSpatialRegistrationParams.describe("Alias for params"),
    query_params:
      OptionalDirectSpatialRegistrationParams.describe("Alias for params"),
    limit: OptionalDirectSpatialRegistrationLimit.describe(
      "Maximum rows to return (default: 100)",
    ),
    maxRows: OptionalDirectSpatialRegistrationLimit.describe("Alias for limit"),
    max_rows: OptionalDirectSpatialRegistrationLimit.describe("Alias for limit"),
    maxResults: OptionalDirectSpatialRegistrationLimit.describe(
      "Alias for limit",
    ),
    max_results: OptionalDirectSpatialRegistrationLimit.describe(
      "Alias for limit",
    ),
  })
  .strict();

const SpatialQueryDirectPostSchema = z
  .object({
    query: z.string(),
    params: OptionalDirectSpatialParams,
    limit: DirectSpatialLimitWithDefault,
  })
  .strict();

export const SpatialQueryValidationSchema = buildValidatedPreprocessSchema(
  preprocessSpatialQueryDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  SpatialQueryDirectPostSchema,
  "Invalid parameters: expected a clean plain object with valid spatialite_query parameters",
);

const SpatialQueryCodeModePostSchema = z
  .object({
    query: z.string(),
    params: OptionalSpatialParams,
    limit: z.preprocess(
      coerceNumber,
      DirectSpatialLimitNumber.default(100),
    ),
  })
  .strict();

export const SpatialQueryCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSpatialQueryInput,
    INVALID_CORE_QUERY_INPUT,
    SpatialQueryCodeModePostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_query parameters",
  );

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_analyze`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors so omitted
 * `geometryColumn` preserves auto-detection of custom geometry columns.
 */
export const SpatialAnalysisSchema = z
  .object({
    analysisType: OptionalDirectSpatialString.describe(
      "Type of spatial analysis: nearest_neighbor, point_in_polygon, distance_matrix, spatial_extent (required unless provided via an alias)",
    ),
    type: OptionalDirectSpatialString.describe("Alias for analysisType"),
    analysis: OptionalDirectSpatialString.describe("Alias for analysisType"),
    op: OptionalDirectSpatialString.describe("Alias for analysisType"),
    operation: OptionalDirectSpatialString.describe("Alias for analysisType"),
    action: OptionalDirectSpatialString.describe("Alias for analysisType"),
    mode: OptionalDirectSpatialString.describe("Alias for analysisType"),
    analysis_type: OptionalDirectSpatialString.describe("Alias for analysisType"),
    sourceTable: OptionalDirectSpatialString.describe(
      "Source table for analysis (required unless provided via an alias)",
    ),
    table: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    tableName: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    tbl: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    source: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    table_name: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    source_table: OptionalDirectSpatialString.describe("Alias for sourceTable"),
    targetTable: OptionalDirectSpatialString.describe(
      "Target table for operations. For point_in_polygon, this should contain POLYGON geometries while sourceTable contains POINTs",
    ),
    target: OptionalDirectSpatialString.describe("Alias for targetTable"),
    target_table: OptionalDirectSpatialString.describe("Alias for targetTable"),
    geometryColumn: OptionalDirectSpatialString.describe(
      "Geometry column name for source table (auto-detected or default: geom)",
    ),
    geomColumn: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    column: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    col: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    geom: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    geometry: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    sourceGeometryColumn: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    sourceColumn: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    geometry_column: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    geom_column: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    source_geometry_column: OptionalDirectSpatialString.describe(
      "Alias for geometryColumn",
    ),
    source_column: OptionalDirectSpatialString.describe("Alias for geometryColumn"),
    targetGeometryColumn: OptionalDirectSpatialString.describe(
      "Geometry column name for target table (defaults to geometryColumn or auto-detected)",
    ),
    targetGeomColumn: OptionalDirectSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    targetColumn: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    targetCol: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    targetGeom: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    target_geometry_column: OptionalDirectSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    target_geom_column: OptionalDirectSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    target_column: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    target_col: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    target_geom: OptionalDirectSpatialString.describe("Alias for targetGeometryColumn"),
    limit: OptionalDirectSpatialRegistrationLimit.describe(
      "Limit results (default: 100)",
    ),
    maxRows: OptionalDirectSpatialRegistrationLimit.describe("Alias for limit"),
    max_rows: OptionalDirectSpatialRegistrationLimit.describe("Alias for limit"),
    maxResults: OptionalDirectSpatialRegistrationLimit.describe(
      "Alias for limit",
    ),
    max_results: OptionalDirectSpatialRegistrationLimit.describe(
      "Alias for limit",
    ),
    excludeSelf: OptionalDirectSpatialBool.describe(
      "For nearest_neighbor and distance_matrix: exclude self-matches when source and target tables are the same (default: true)",
    ),
    exclude_self: OptionalDirectSpatialBool.describe("Alias for excludeSelf"),
    includeGeometry: OptionalDirectSpatialBool.describe(
      "Include full WKT geometry in results (default: false to reduce payload size)",
    ),
    include_geometry: OptionalDirectSpatialBool.describe("Alias for includeGeometry"),
    schema: OptionalDirectSpatialString.describe(
      "Schema/database qualifier for source and target tables",
    ),
    database: OptionalDirectSpatialString.describe("Alias for schema"),
    db: OptionalDirectSpatialString.describe("Alias for schema"),
    alias: OptionalDirectSpatialString.describe("Alias for schema"),
    sourceSchema: OptionalDirectSpatialString.describe(
      "Schema/database qualifier for sourceTable",
    ),
    source_schema: OptionalDirectSpatialString.describe("Alias for sourceSchema"),
    targetSchema: OptionalDirectSpatialString.describe(
      "Schema/database qualifier for targetTable",
    ),
    target_schema: OptionalDirectSpatialString.describe("Alias for targetSchema"),
  })
  .strict();

const SpatialAnalysisDirectPreDerivePostSchema = z
  .object({
    analysisType: z.string().optional(),
    sourceTable: z.string().optional(),
    targetTable: NonBlankOptionalDirectSpatialString,
    geometryColumn: NonBlankOptionalDirectSpatialString,
    targetGeometryColumn: NonBlankOptionalDirectSpatialString,
    limit: OptionalDirectSpatialLimit,
    excludeSelf: OptionalDirectSpatialBool,
    includeGeometry: OptionalDirectSpatialBool,
    schema: NonBlankOptionalDirectSpatialString,
    sourceSchema: NonBlankOptionalDirectSpatialString,
    targetSchema: NonBlankOptionalDirectSpatialString,
  })
  .strict();

export const SpatialAnalysisPreDeriveSchema = buildValidatedPreprocessSchema(
  preprocessSpatialAnalysisDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  SpatialAnalysisDirectPreDerivePostSchema,
  "Invalid parameters: expected a clean plain object with valid spatialite_analyze parameters",
);

const SpatialAnalysisDirectPostSchema = z
  .object({
    analysisType: z.string(),
    sourceTable: z.string(),
    targetTable: NonBlankOptionalDirectSpatialString,
    geometryColumn: z.preprocess(
      directSpatialNullToUndefined,
      z
        .string()
        .refine((val) => val.trim().length > 0, {
          message: "Identifier cannot be empty or whitespace-only",
        })
        .optional()
        .default("geom"),
    ),
    targetGeometryColumn: NonBlankOptionalDirectSpatialString,
    limit: DirectSpatialLimitWithDefault,
    excludeSelf: z.preprocess(
      directSpatialNullToUndefined,
      z.boolean().default(true),
    ),
    includeGeometry: z.preprocess(
      directSpatialNullToUndefined,
      z.boolean().default(false),
    ),
  })
  .strict();

export const SpatialAnalysisValidationSchema = buildValidatedPreprocessSchema(
  preprocessSpatialAnalysisDirectInput,
  INVALID_SPATIAL_DIRECT_INPUT,
  SpatialAnalysisDirectPostSchema,
  "Invalid parameters: expected a clean plain object with valid spatialite_analyze parameters",
);

const SpatialAnalysisPreDeriveCodeModePostSchema = z
  .object({
    analysisType: z.string().optional(),
    sourceTable: z.string().optional(),
    targetTable: OptionalSpatialCoercedString,
    geometryColumn: OptionalSpatialCoercedString,
    targetGeometryColumn: OptionalSpatialCoercedString,
    limit: OptionalSpatialLimit,
    excludeSelf: OptionalSpatialBool,
    includeGeometry: OptionalSpatialBool,
    schema: OptionalSpatialString,
    sourceSchema: OptionalSpatialString,
    targetSchema: OptionalSpatialString,
  })
  .strict();

export const SpatialAnalysisPreDeriveCodeModeSchema =
  buildValidatedPreprocessSchema(
    preprocessSpatialAnalysisInput,
    INVALID_CORE_QUERY_INPUT,
    SpatialAnalysisPreDeriveCodeModePostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_analyze parameters",
  );

const SpatialAnalysisCodeModePostSchema = z
  .object({
    analysisType: z.string(),
    sourceTable: z.string(),
    targetTable: OptionalSpatialCoercedString,
    geometryColumn: z.preprocess(
      coerceOptionalString,
      z.string().optional().default("geom"),
    ),
    targetGeometryColumn: OptionalSpatialCoercedString,
    limit: z.preprocess(
      coerceNumber,
      DirectSpatialLimitNumber.default(100),
    ),
    excludeSelf: z.preprocess(coerceBoolean, z.boolean().default(true)),
    includeGeometry: z.preprocess(coerceBoolean, z.boolean().default(false)),
  })
  .strict();

export const SpatialAnalysisCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSpatialAnalysisInput,
    INVALID_CORE_QUERY_INPUT,
    SpatialAnalysisCodeModePostSchema,
    "Invalid parameters: expected a clean plain object with valid spatialite_analyze parameters",
  );
