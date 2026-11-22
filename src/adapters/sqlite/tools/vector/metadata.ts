/**
 * Vector Metadata Tool Implementations
 *
 * Count, stats, dimensions, normalize, and distance tools.
 */

import {
  euclideanDistance,
  dotProduct,
  cosineSimilarity,
  normalizeVector,
  vectorMagnitude,
} from "./helpers.js";
import { validateDimensions } from "./storage.js";
import { resolveVectorMetadataTarget } from "./metadata-target.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  VectorDimensionsOutputSchema,
  VectorNormalizeOutputSchema,
  VectorDistanceOutputSchema,
  VectorNormalizeSchema,
  VectorNormalizeValidationSchema,
  VectorNormalizeDirectValidationSchema,
  VectorDistanceSchema,
  VectorDistanceValidationSchema,
  VectorDistanceDirectValidationSchema,
  VectorDimensionsSchema,
  VectorDimensionsValidationSchema,
  VectorDimensionsDirectValidationSchema,
  VECTOR_DIMENSIONS_ALIASES,
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
} from "../../schemas/vector.js";
import { unwrapVectorTupleOrMapParams } from "../../schemas/vector/helpers-unwrap.js";
import { resolveVectorDatabaseNotFound } from "./table-resolution.js";

export {
  createVectorCountTool,
  createVectorStatsTool,
} from "./metadata-table-tools.js";

/**
 * Get vector dimensions
 */
export function createVectorDimensionsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_dimensions",
    description: "Get the dimensions of vectors in a table.",
    group: "vector",
    inputSchema: VectorDimensionsSchema,
    outputSchema: VectorDimensionsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Dimensions"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const explicitSchema = isCodeMode
        ? extractExplicitVectorSchema(
            params,
            (input) => unwrapVectorTupleOrMapParams(input, "dimensions", "table"),
            VECTOR_DIMENSIONS_ALIASES,
            true,
          )
        : extractDirectExplicitVectorSchema(params);
      try {
        const input = (
          isCodeMode
            ? VectorDimensionsValidationSchema
            : VectorDimensionsDirectValidationSchema
        ).parse(params);

        // Validate table and column exist before returning inferred dimensions (supports literal dotted tables, quoted/qualified columns, and positional schema+table in Code Mode)
        const {
          resolvedTable,
          rawVectorCol: resolvedRawCol,
          pragmaRows,
        } = await resolveVectorMetadataTarget(
          adapter,
          input.table,
          input.vectorColumn,
          "vector",
          isCodeMode,
        );
        const rawVectorCol = resolvedRawCol ?? unquoteIdentifier(input.vectorColumn);

        if (!pragmaRows || pragmaRows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.table },
          );
        }

        const colExists = pragmaRows.some(
          (r: unknown) =>
            typeof r === "object" &&
            r !== null &&
            "name" in r &&
            typeof r.name === "string" &&
            r.name.toLowerCase() === rawVectorCol.toLowerCase(),
        );
        if (!colExists) {
          throw new ResourceNotFoundError(
            `Column '${rawVectorCol}' not found in table '${resolvedTable.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: rawVectorCol },
          );
        }

        const { expectedDims, uniform } = await validateDimensions(
          adapter,
          resolvedTable.table,
          resolvedTable.safeTable,
          rawVectorCol,
        );

        if (expectedDims === undefined) {
          if (uniform === false) {
            return {
              success: true,
              dimensions: null,
              message: "Vectors found but they have mixed dimensions",
            };
          }
          return {
            success: true,
            dimensions: null,
            message: "No vectors found and no default dimensions specified in schema",
          };
        }

        return {
          success: true,
          dimensions: expectedDims,
        };
      } catch (error: unknown) {
        return await resolveVectorDatabaseNotFound(
          adapter,
          explicitSchema,
          error,
        );
      }
    },
  };
}

/**
 * Normalize a vector
 */
export function createVectorNormalizeTool(): ToolDefinition {
  return {
    name: "sqlite_vector_normalize",
    description: "Normalize a vector to unit length.",
    group: "vector",
    inputSchema: VectorNormalizeSchema,
    outputSchema: VectorNormalizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Normalize Vector"),
    handler: (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = (
          isCodeMode
            ? VectorNormalizeValidationSchema
            : VectorNormalizeDirectValidationSchema
        ).parse(params);

        if (input.vector.length === 0) {
          throw new ValidationError(
            "vector is required and must be a non-empty array of numbers",
          );
        }

        const normalized = normalizeVector(input.vector);

        const originalMagnitude = vectorMagnitude(input.vector);
        const result = {
          success: true,
          original: input.vector,
          normalized,
          ...(Number.isFinite(originalMagnitude) ? { originalMagnitude } : {}),
        };

        return Promise.resolve(result);
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Calculate distance between two vectors
 */
export function createVectorDistanceTool(): ToolDefinition {
  return {
    name: "sqlite_vector_distance",
    description: "Calculate distance or similarity between two vectors.",
    group: "vector",
    inputSchema: VectorDistanceSchema,
    outputSchema: VectorDistanceOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Distance"),
    handler: (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = (
          isCodeMode
            ? VectorDistanceValidationSchema
            : VectorDistanceDirectValidationSchema
        ).parse(params);

        if (input.vector1.length === 0 || input.vector2.length === 0) {
          throw new ValidationError(
            "vector1 and vector2 are required and must be non-empty arrays of numbers",
          );
        }

        if (input.vector1.length !== input.vector2.length) {
          throw new ValidationError("Vector dimensions must match", "DIMENSION_MISMATCH");
        }

        let result: number;
        switch (input.metric) {
          case "euclidean":
            result = euclideanDistance(input.vector1, input.vector2);
            break;
          case "dot":
            result = dotProduct(input.vector1, input.vector2);
            break;
          case "cosine":
            result = 1 - cosineSimilarity(input.vector1, input.vector2);
            if (result < 0 || Object.is(result, -0) || result <= 1e-9) {
              result = 0;
            } else if (Math.abs(result - 2) <= 1e-9) {
              result = 2;
            } else if (Math.abs(result - 1) <= 1e-12) {
              result = 1;
            }
            break;
        }

        if (!Number.isFinite(result)) {
          throw new ValidationError(
            "Distance calculation resulted in a non-finite value (e.g. overflow)",
            "VECTOR_CALCULATION_ERROR",
          );
        }

        return Promise.resolve({
          success: true,
          metric: input.metric,
          distance: result,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}
