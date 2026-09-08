import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { SpatialiteTransformOutputSchema } from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import { GeometryTransformSchema, VALID_OPERATIONS } from "./schemas.js";

/**
 * Geometry transformation operations
 */
export function createGeometryTransformTool(adapter: NativeSqliteAdapter): ToolDefinition {
    return {
    name: "sqlite_spatialite_transform",
    description:
      "Perform geometry operations: buffer, intersection, union, centroid, simplify.",
    group: "geo",
    inputSchema: GeometryTransformSchema,
    outputSchema: SpatialiteTransformOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Transform"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = GeometryTransformSchema.parse(params);

        ensureSpatialite(adapter);

        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (
          !VALID_OPERATIONS.some((operation) => operation === input.operation)
        ) {
          return {
            success: false,
            error: `Invalid operation: '${input.operation}'. Must be one of: ${VALID_OPERATIONS.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        const binaryOps = ["intersection", "union", "difference"];
        if (binaryOps.includes(input.operation) && !input.geometry2) {
          return {
            success: false,
            error: `Operation '${input.operation}' requires 'geometry2'`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // M-1b: Use parameterized queries for WKT geometry strings (CWE-89 remediation)
        let query: string;

        switch (input.operation) {
          case "buffer": {
            if (input.distance > 1e6 || input.distance < -1e6) {
              return {
                success: false,
                error: `Invalid distance: '${input.distance}'. Buffer distance must be between -1e6 and 1e6.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            const bufferGeom = `Buffer(GeomFromText(?, CAST(? AS INTEGER)), ?)`;
            // Auto-simplify buffer output with adaptive tolerance based on buffer distance
            // Tolerance scales with distance (1% of buffer distance) for effective vertex reduction
            // Use simplifyTolerance: 0 to disable, or specify custom tolerance
            const defaultTolerance = Math.max(0.0001, Math.abs(input.distance) * 0.01);
            const tolerance = input.simplifyTolerance ?? defaultTolerance;
            
            if (tolerance < 0) {
              return {
                success: false,
                error: `Invalid simplifyTolerance: '${tolerance}'. Simplify tolerance must be non-negative.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }

            const finalGeom =
              tolerance > 0
                ? `Simplify(${bufferGeom}, ${String(tolerance)})`
                : bufferGeom;
            query = `SELECT AsText(${finalGeom}) as result`;
            queryParams.push(input.geometry1, input.srid, input.distance);
            break;
          }

          case "intersection": {
            const intersectionGeom = `Intersection(GeomFromText(?, CAST(? AS INTEGER)), GeomFromText(?, CAST(? AS INTEGER)))`;
            query = `SELECT AsText(${intersectionGeom}) as result`;
            queryParams.push(
              input.geometry1,
              input.srid,
              input.geometry2,
              input.srid,
            );
            break;
          }

          case "union": {
            const unionGeom = `GUnion(GeomFromText(?, CAST(? AS INTEGER)), GeomFromText(?, CAST(? AS INTEGER)))`;
            query = `SELECT AsText(${unionGeom}) as result`;
            queryParams.push(
              input.geometry1,
              input.srid,
              input.geometry2,
              input.srid,
            );
            break;
          }

          case "difference": {
            const differenceGeom = `Difference(GeomFromText(?, CAST(? AS INTEGER)), GeomFromText(?, CAST(? AS INTEGER)))`;
            query = `SELECT AsText(${differenceGeom}) as result`;
            queryParams.push(
              input.geometry1,
              input.srid,
              input.geometry2,
              input.srid,
            );
            break;
          }

          case "centroid": {
            const centroidGeom = `Centroid(GeomFromText(?, CAST(? AS INTEGER)))`;
            query = `SELECT AsText(${centroidGeom}) as result`;
            queryParams.push(input.geometry1, input.srid);
            break;
          }

          case "envelope": {
            const envelopeGeom = `Envelope(GeomFromText(?, CAST(? AS INTEGER)))`;
            query = `SELECT AsText(${envelopeGeom}) as result`;
            queryParams.push(input.geometry1, input.srid);
            break;
          }

          case "simplify": {
            if (input.distance < 0) {
              return {
                success: false,
                error: `Invalid distance: '${input.distance}'. Simplify tolerance must be non-negative.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            const simplifyGeom = `Simplify(GeomFromText(?, CAST(? AS INTEGER)), ?)`;
            query = `SELECT AsText(${simplifyGeom}) as result`;
            queryParams.push(input.geometry1, input.srid, input.distance);
            break;
          }

          default:
            // Unreachable — handler-level validation above catches invalid values
            query = "SELECT 1";
        }

        const result = await adapter.executeReadQuery(query, queryParams);
        const wktResult = result.rows?.[0]?.["result"] as string | undefined;

        // Check for null result which can mean invalid geometry OR empty spatial result (e.g., disjoint intersection)
        if (wktResult === null || wktResult === undefined) {
          // Verify if the input geometries were actually invalid
          const validityQuery = binaryOps.includes(input.operation)
            ? `SELECT GeomFromText(?) IS NULL as g1_invalid, GeomFromText(?) IS NULL as g2_invalid`
            : `SELECT GeomFromText(?) IS NULL as g1_invalid`;
          const validityParams = binaryOps.includes(input.operation)
            ? [input.geometry1, input.geometry2]
            : [input.geometry1];

          const validityCheck = await adapter.executeReadQuery(validityQuery, validityParams);
          const g1Invalid = validityCheck.rows?.[0]?.["g1_invalid"] === 1;
          const g2Invalid = binaryOps.includes(input.operation) && validityCheck.rows?.[0]?.["g2_invalid"] === 1;

          if (g1Invalid || g2Invalid) {
            const errorMsg = binaryOps.includes(input.operation)
              ? `Invalid geometry: Could not parse '${input.geometry1}' or '${input.geometry2}' as WKT`
              : `Invalid geometry: '${input.geometry1}' could not be parsed as WKT`;

            return {
              success: false,
              error: errorMsg,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }

          // If geometries are valid but result is null, it's a valid empty result for binary ops
          if (!binaryOps.includes(input.operation)) {
            return {
              success: false,
              error: `Operation '${input.operation}' failed to process the geometry (possible parameter overflow or internal error)`,
              code: "INTERNAL_ERROR",
              category: "internal",
              recoverable: false,
            };
          }

          return {
            success: true,
            operation: input.operation,
          };
        }

        return {
          success: true,
          operation: input.operation,
          result: wktResult,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
    };
}
