import { z } from "zod";
import { nullToUndefined } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceOptionalString,
} from "./schema-coercers.js";
import {
  coerceDirectSpatialNumber,
  coerceDirectSpatialParams,
  directSpatialNullToUndefined,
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

const OptionalDirectSpatialParams = z.preprocess(
  coerceDirectSpatialParams,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
);

const DirectSpatialLimitNumber = z
  .number()
  .int()
  .nonnegative()
  .refine((n) => Number.isSafeInteger(n), {
    message: "limit must be a safe integer",
  });

const OptionalDirectSpatialRegistrationLimit = z.preprocess(
  coerceDirectSpatialNumber,
  z.number().int().optional(),
);

const OptionalDirectSpatialLimit = z.preprocess(
  coerceDirectSpatialNumber,
  DirectSpatialLimitNumber.optional(),
);

const OptionalDirectSpatialBool = z.preprocess(
  directSpatialNullToUndefined,
  z.boolean().optional(),
);

const OptionalSpatialString = z.preprocess(nullToUndefined, z.string().optional());

const OptionalSpatialCoercedString = z.preprocess(
  coerceOptionalString,
  z.string().optional(),
);

const OptionalSpatialParams = z.preprocess(
  coerceSpatialBindParams,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
);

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
    params: OptionalDirectSpatialParams.describe("Query parameters (array or object)"),
    parameters: OptionalDirectSpatialParams.describe("Alias for params"),
    values: OptionalDirectSpatialParams.describe("Alias for params"),
    args: OptionalDirectSpatialParams.describe("Alias for params"),
    queryParams: OptionalDirectSpatialParams.describe("Alias for params"),
    query_params: OptionalDirectSpatialParams.describe("Alias for params"),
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
    limit: z.preprocess(
      coerceDirectSpatialNumber,
      DirectSpatialLimitNumber.default(100),
    ),
  })
  .strict();

export const SpatialQueryValidationSchema = z.preprocess(
  preprocessSpatialQueryDirectInput,
  SpatialQueryDirectPostSchema,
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

export const SpatialQueryCodeModeValidationSchema = z.preprocess(
  preprocessSpatialQueryInput,
  SpatialQueryCodeModePostSchema,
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

export const SpatialAnalysisPreDeriveSchema = z.preprocess(
  preprocessSpatialAnalysisDirectInput,
  SpatialAnalysisDirectPreDerivePostSchema,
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
    limit: z.preprocess(
      coerceDirectSpatialNumber,
      DirectSpatialLimitNumber.default(100),
    ),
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

export const SpatialAnalysisValidationSchema = z.preprocess(
  preprocessSpatialAnalysisDirectInput,
  SpatialAnalysisDirectPostSchema,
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

export const SpatialAnalysisPreDeriveCodeModeSchema = z.preprocess(
  preprocessSpatialAnalysisInput,
  SpatialAnalysisPreDeriveCodeModePostSchema,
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

export const SpatialAnalysisCodeModeValidationSchema = z.preprocess(
  preprocessSpatialAnalysisInput,
  SpatialAnalysisCodeModePostSchema,
);
