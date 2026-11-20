/**
 * SpatiaLite Zod Schemas
 *
 * Input validation schemas for all SpatiaLite tool parameters.
 */

import {
  VALID_ANALYSIS_TYPES,
  VALID_COLUMN_TYPES,
  VALID_FORMATS,
  VALID_GEOMETRY_TYPES,
  VALID_INDEX_ACTIONS,
  VALID_OPERATIONS,
} from "./schema-coercers.js";

// Required enum constants exported for handler-level validation.
// Required enums can't use z.preprocess coercion because the SDK's .partial()
// wraps the preprocess in .optional(), but the inner z.enum() still rejects
// undefined — producing raw MCP -32602 errors. Instead, use z.string() in
// the schema and validate in the handler's try/catch.
export {
  VALID_GEOMETRY_TYPES,
  VALID_ANALYSIS_TYPES,
  VALID_INDEX_ACTIONS,
  VALID_FORMATS,
  VALID_OPERATIONS,
  VALID_COLUMN_TYPES,
};

export {
  LoadSpatialiteSchema,
  LoadSpatialiteValidationSchema,
  LoadSpatialiteCodeModeValidationSchema,
  CreateSpatialTableSchema,
  CreateSpatialTableValidationSchema,
  CreateSpatialTableCodeModeValidationSchema,
} from "./load-create-schemas.js";

export {
  SpatialQuerySchema,
  SpatialQueryValidationSchema,
  SpatialQueryCodeModeValidationSchema,
  SpatialAnalysisSchema,
  SpatialAnalysisPreDeriveSchema,
  SpatialAnalysisPreDeriveCodeModeSchema,
  SpatialAnalysisValidationSchema,
  SpatialAnalysisCodeModeValidationSchema,
} from "./query-analysis-schemas.js";

export {
  SpatialIndexSchema,
  SpatialIndexValidationSchema,
  SpatialIndexCodeModeValidationSchema,
  GeometryTransformSchema,
  GeometryTransformValidationSchema,
  GeometryTransformCodeModeValidationSchema,
} from "./index-transform-schemas.js";

export {
  SpatialImportSchema,
  SpatialImportValidationSchema,
  SpatialImportCodeModeValidationSchema,
} from "./import-schemas.js";
