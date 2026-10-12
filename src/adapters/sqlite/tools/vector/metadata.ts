import { euclideanDistance, dotProduct, cosineSimilarity , getJsonArrayValidCondition } from "./helpers.js";
import { normalizeVector, parseVector, vectorMagnitude } from "./helpers.js";
import { validateDimensions } from "./storage.js";
/**
 * Vector Metadata Tool Implementations
 *
 * Count, stats, dimensions, normalize, and distance tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  VectorCountOutputSchema,
  VectorStatsOutputSchema,
  VectorDimensionsOutputSchema,
  VectorNormalizeOutputSchema,
  VectorDistanceOutputSchema,
} from "../../schemas/vector.js";
import {
  VectorNormalizeSchema,
  VectorDistanceSchema,
  VectorCountSchema,
  VectorStatsSchema,
  VectorDimensionsSchema,
} from "../../schemas/vector.js";

/**
 * Count vectors
 */
export function createVectorCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_count",
    description: "Count vectors in a table.",
    group: "vector",
    inputSchema: VectorCountSchema,
    outputSchema: VectorCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = VectorCountSchema.parse(params);

        // Validate and quote table name
        const table = quoteIdentifier(input.table);

        let sql = `SELECT COUNT(*) as count FROM ${table}`;
        if (input.dimensions !== undefined) {
          // Verify table has a dimensions column before querying
          const dims = await validateDimensions(adapter, input.table, table, input.vectorColumn);
          if (dims.hasDimsColumn) {
            sql += ` WHERE dimensions = ${input.dimensions}`;
            if (input.vectorColumn) {
              const vc = quoteSingleIdentifier(input.vectorColumn);
              sql += ` AND CASE WHEN ${getJsonArrayValidCondition(vc)} THEN json_array_length(${vc}) = ${input.dimensions} AND NOT EXISTS (SELECT 1 FROM json_each(${vc}) WHERE type NOT IN ('integer', 'real')) WHEN typeof(${vc}) = 'blob' THEN length(${vc}) = ${input.dimensions * 4} ELSE 0 END`;
            }
          } else if (input.vectorColumn) {
            const vc = quoteSingleIdentifier(input.vectorColumn);
            sql += ` WHERE CASE WHEN ${getJsonArrayValidCondition(vc)} THEN json_array_length(${vc}) = ${input.dimensions} AND NOT EXISTS (SELECT 1 FROM json_each(${vc}) WHERE type NOT IN ('integer', 'real')) WHEN typeof(${vc}) = 'blob' THEN length(${vc}) = ${input.dimensions * 4} ELSE 0 END`;
          } else {
            throw new ValidationError(`Cannot filter by dimensions: table '${input.table}' does not have a 'dimensions' column and 'vectorColumn' was not provided`);
          }
        } else if (input.vectorColumn) {
          const vc = quoteSingleIdentifier(input.vectorColumn);
          sql += ` WHERE CASE WHEN ${getJsonArrayValidCondition(vc)} THEN json_array_length(${vc}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${vc}) WHERE type NOT IN ('integer', 'real')) WHEN typeof(${vc}) = 'blob' THEN length(${vc}) % 4 = 0 AND length(${vc}) > 0 ELSE 0 END`;
        }
        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          count: result.rows?.[0]?.["count"] ?? 0,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Vector statistics
 */
export function createVectorStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_stats",
    description: "Get statistics about vectors in a table.",
    group: "vector",
    inputSchema: VectorStatsSchema,
    outputSchema: VectorStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorStatsSchema.parse(params);
        const queryParams: unknown[] = [];

        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const vectorColumn = quoteSingleIdentifier(input.vectorColumn);
        const condition = `CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json_array_length(${vectorColumn}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${vectorColumn}) WHERE type NOT IN ('integer', 'real')) WHEN typeof(${vectorColumn}) = 'blob' THEN length(${vectorColumn}) % 4 = 0 AND length(${vectorColumn}) > 0 ELSE 0 END`;

        // Get expected dimensions first
        let expectedDims: number | undefined;
        try {
          const dims = await validateDimensions(adapter, input.table, table, input.vectorColumn);
          if (dims.expectedDims !== undefined && !dims.inferred) {
            expectedDims = dims.expectedDims;
          }
        } catch {
          // Ignore validation errors, fall back to inferring dimensions
        }

        // Get sample of vectors
        const sql = `SELECT CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json(${vectorColumn}) ELSE ${vectorColumn} END as _vec FROM ${table} WHERE ${condition} LIMIT ${input.sampleSize}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        let validCount = 0;
        let minMag = Infinity;
        let maxMag = -Infinity;
        let avgMag = 0;
        let inferredDims: number | null = null;
        let uniformDims = true;

        const rows = result.rows ?? [];

        for (let i = 0; i < rows.length; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          try {
            const rawVector = row["_vec"];
            const v = parseVector(rawVector);
            
            if (expectedDims !== undefined && v.length !== expectedDims) {
              continue; // Skip vectors that don't match the expected schema dimension
            }
            
            if (inferredDims === null) {
              inferredDims = v.length;
            } else if (inferredDims !== v.length) {
              uniformDims = false;
            }
            
            const mag = vectorMagnitude(v);
            if (Number.isFinite(mag)) {
              validCount++;
              avgMag += (mag - avgMag) / validCount;
              if (mag < minMag) minMag = mag;
              if (mag > maxMag) maxMag = mag;
            }
          } catch {
            // Ignore malformed vectors in stats
          }
        }

        if (validCount === 0) {
          return {
            success: true,
            sampleSize: 0,
            ...(expectedDims !== undefined ? { dimensions: expectedDims } : {}),
            message: "No valid vectors found with finite magnitudes",
          };
        }

        return {
          success: true,
          sampleSize: validCount,
          dimensions: expectedDims ?? (uniformDims ? inferredDims : undefined),
          magnitudeStats: {
            min: minMag,
            max: maxMag,
            avg: avgMag,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDimensionsSchema.parse(params);

        // Validate table and column exist before returning inferred dimensions
        const { schema, table } = parseTableReference(input.table);
        const schemaPrefix = schema ? `${quoteSingleIdentifier(schema)}.` : "";
        const pragmaResult = await adapter.executeReadQuery(
          `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(table)})`
        );
        
        if (!pragmaResult.rows || pragmaResult.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.table }
          );
        }
        
        const colExists = pragmaResult.rows.some((r: unknown) => 
          typeof r === 'object' && r !== null && 'name' in r && typeof r.name === 'string' && r.name.toLowerCase() === input.vectorColumn.toLowerCase()
        );
        if (!colExists) {
           throw new ResourceNotFoundError(
            `Column '${input.vectorColumn}' not found in table '${input.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: input.vectorColumn }
          );
        }

        const { expectedDims, uniform } = await validateDimensions(
          adapter,
          input.table,
          quoteIdentifier(input.table),
          input.vectorColumn,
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
        return formatHandlerError(error);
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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorNormalizeSchema.parse(params);
        //       const queryParams: unknown[] = [];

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
          ...(Number.isFinite(originalMagnitude) ? { originalMagnitude } : {})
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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDistanceSchema.parse(params);
        //       const queryParams: unknown[] = [];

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
            if (result < 0 || Object.is(result, -0)) {
              result = 0;
            } else if (result <= 1e-9) {
              result = 0;
            }
            break;
        }

        if (!Number.isFinite(result)) {
          throw new ValidationError(
            "Distance calculation resulted in a non-finite value (e.g. overflow)",
            "VECTOR_CALCULATION_ERROR"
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
