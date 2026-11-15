import { z } from "zod";
import { nullToUndefined } from "../../../sqlite/schemas/core/queries-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceOptionalString,
} from "./schema-coercers.js";
import {
  coerceSpatialBindParams,
  preprocessSpatialAnalysisInput,
  preprocessSpatialQueryInput,
} from "./query-analysis-preprocess.js";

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
 * empty `{}` and documented aliases for handler-level validation.
 */
export const SpatialQuerySchema = z
  .object({
    query: OptionalSpatialString.describe(
      "Spatial SQL query using SpatiaLite functions (required unless provided via an alias)",
    ),
    sql: OptionalSpatialString.describe("Alias for query"),
    statement: OptionalSpatialString.describe("Alias for query"),
    q: OptionalSpatialString.describe("Alias for query"),
    sqlQuery: OptionalSpatialString.describe("Alias for query"),
    sql_query: OptionalSpatialString.describe("Alias for query"),
    params: OptionalSpatialParams.describe("Query parameters (array or object)"),
    parameters: OptionalSpatialParams.describe("Alias for params"),
    values: OptionalSpatialParams.describe("Alias for params"),
    args: OptionalSpatialParams.describe("Alias for params"),
    queryParams: OptionalSpatialParams.describe("Alias for params"),
    query_params: OptionalSpatialParams.describe("Alias for params"),
    limit: OptionalSpatialLimit.describe("Maximum rows to return (default: 100)"),
    maxRows: OptionalSpatialLimit.describe("Alias for limit"),
    max_rows: OptionalSpatialLimit.describe("Alias for limit"),
    maxResults: OptionalSpatialLimit.describe("Alias for limit"),
    max_results: OptionalSpatialLimit.describe("Alias for limit"),
  })
  .strict();

const SpatialQueryPostPreprocessSchema = z
  .object({
    query: z.string(),
    params: OptionalSpatialParams,
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .nonnegative()
        .refine((n) => Number.isSafeInteger(n), {
          message: "limit must be a safe integer",
        })
        .default(100),
    ),
  })
  .strict();

export const SpatialQueryValidationSchema = z.preprocess(
  preprocessSpatialQueryInput,
  SpatialQueryPostPreprocessSchema,
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_spatialite_analyze`.
 * Pure top-level `.strict()` `ZodObject` with no `.default()` injectors so omitted
 * `geometryColumn` preserves auto-detection of custom geometry columns.
 */
export const SpatialAnalysisSchema = z
  .object({
    analysisType: OptionalSpatialString.describe(
      "Type of spatial analysis: nearest_neighbor, point_in_polygon, distance_matrix, spatial_extent (required unless provided via an alias)",
    ),
    type: OptionalSpatialString.describe("Alias for analysisType"),
    analysis: OptionalSpatialString.describe("Alias for analysisType"),
    op: OptionalSpatialString.describe("Alias for analysisType"),
    operation: OptionalSpatialString.describe("Alias for analysisType"),
    action: OptionalSpatialString.describe("Alias for analysisType"),
    mode: OptionalSpatialString.describe("Alias for analysisType"),
    analysis_type: OptionalSpatialString.describe("Alias for analysisType"),
    sourceTable: OptionalSpatialString.describe(
      "Source table for analysis (required unless provided via an alias or qualified geometryColumn)",
    ),
    table: OptionalSpatialString.describe("Alias for sourceTable"),
    tableName: OptionalSpatialString.describe("Alias for sourceTable"),
    tbl: OptionalSpatialString.describe("Alias for sourceTable"),
    source: OptionalSpatialString.describe("Alias for sourceTable"),
    table_name: OptionalSpatialString.describe("Alias for sourceTable"),
    source_table: OptionalSpatialString.describe("Alias for sourceTable"),
    targetTable: OptionalSpatialString.describe(
      "Target table for operations. For point_in_polygon, this should contain POLYGON geometries while sourceTable contains POINTs",
    ),
    target: OptionalSpatialString.describe("Alias for targetTable"),
    target_table: OptionalSpatialString.describe("Alias for targetTable"),
    geometryColumn: OptionalSpatialString.describe(
      "Geometry column name for source table (auto-detected or default: geom)",
    ),
    geomColumn: OptionalSpatialString.describe("Alias for geometryColumn"),
    column: OptionalSpatialString.describe("Alias for geometryColumn"),
    col: OptionalSpatialString.describe("Alias for geometryColumn"),
    geom: OptionalSpatialString.describe("Alias for geometryColumn"),
    geometry: OptionalSpatialString.describe("Alias for geometryColumn"),
    sourceGeometryColumn: OptionalSpatialString.describe("Alias for geometryColumn"),
    sourceColumn: OptionalSpatialString.describe("Alias for geometryColumn"),
    geometry_column: OptionalSpatialString.describe("Alias for geometryColumn"),
    geom_column: OptionalSpatialString.describe("Alias for geometryColumn"),
    source_geometry_column: OptionalSpatialString.describe(
      "Alias for geometryColumn",
    ),
    source_column: OptionalSpatialString.describe("Alias for geometryColumn"),
    targetGeometryColumn: OptionalSpatialString.describe(
      "Geometry column name for target table (defaults to geometryColumn or auto-detected)",
    ),
    targetGeomColumn: OptionalSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    targetColumn: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    targetCol: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    targetGeom: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    target_geometry_column: OptionalSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    target_geom_column: OptionalSpatialString.describe(
      "Alias for targetGeometryColumn",
    ),
    target_column: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    target_col: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    target_geom: OptionalSpatialString.describe("Alias for targetGeometryColumn"),
    limit: OptionalSpatialLimit.describe("Limit results (default: 100)"),
    maxRows: OptionalSpatialLimit.describe("Alias for limit"),
    max_rows: OptionalSpatialLimit.describe("Alias for limit"),
    maxResults: OptionalSpatialLimit.describe("Alias for limit"),
    max_results: OptionalSpatialLimit.describe("Alias for limit"),
    excludeSelf: OptionalSpatialBool.describe(
      "For nearest_neighbor and distance_matrix: exclude self-matches when source and target tables are the same (default: true)",
    ),
    exclude_self: OptionalSpatialBool.describe("Alias for excludeSelf"),
    includeGeometry: OptionalSpatialBool.describe(
      "Include full WKT geometry in results (default: false to reduce payload size)",
    ),
    include_geometry: OptionalSpatialBool.describe("Alias for includeGeometry"),
    schema: OptionalSpatialString.describe(
      "Schema/database qualifier for source and target tables",
    ),
    database: OptionalSpatialString.describe("Alias for schema"),
    db: OptionalSpatialString.describe("Alias for schema"),
    alias: OptionalSpatialString.describe("Alias for schema"),
    sourceSchema: OptionalSpatialString.describe(
      "Schema/database qualifier for sourceTable",
    ),
    source_schema: OptionalSpatialString.describe("Alias for sourceSchema"),
    targetSchema: OptionalSpatialString.describe(
      "Schema/database qualifier for targetTable",
    ),
    target_schema: OptionalSpatialString.describe("Alias for targetSchema"),
  })
  .strict();

const SpatialAnalysisPreDerivePostSchema = z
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

export const SpatialAnalysisPreDeriveSchema = z.preprocess(
  preprocessSpatialAnalysisInput,
  SpatialAnalysisPreDerivePostSchema,
);

const SpatialAnalysisPostPreprocessSchema = z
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
      z
        .number()
        .int()
        .nonnegative()
        .refine((n) => Number.isSafeInteger(n), {
          message: "limit must be a safe integer",
        })
        .default(100),
    ),
    excludeSelf: z.preprocess(coerceBoolean, z.boolean().default(true)),
    includeGeometry: z.preprocess(coerceBoolean, z.boolean().default(false)),
  })
  .strict();

export const SpatialAnalysisValidationSchema = z.preprocess(
  preprocessSpatialAnalysisInput,
  SpatialAnalysisPostPreprocessSchema,
);
