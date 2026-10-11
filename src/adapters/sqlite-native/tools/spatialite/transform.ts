import type { RequestContext, ToolDefinition } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { SpatialiteTransformOutputSchema } from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";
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
          throw new ValidationError(
            `Invalid operation: '${input.operation.substring(0, 50)}'. Must be one of: ${VALID_OPERATIONS.join(", ")}`,
            "VALIDATION_ERROR"
          );
        }

        const binaryOps = ["intersection", "union", "difference"];
        if (binaryOps.includes(input.operation) && !input.geometry2) {
          throw new ValidationError(
            `Operation '${input.operation.substring(0, 50)}' requires 'geometry2'`,
            "VALIDATION_ERROR"
          );
        }

        // M-1b: Use parameterized queries for WKT geometry strings (CWE-89 remediation)
        let query: string;

        switch (input.operation) {
          case "buffer": {
            if (input.distance > 1e6 || input.distance < -1e6) {
              throw new ValidationError(
                `Invalid distance: '${input.distance}'. Buffer distance must be between -1e6 and 1e6.`,
                "VALIDATION_ERROR"
              );
            }
            const bufferGeom = `Buffer(GeomFromText(?, CAST(? AS INTEGER)), ?)`;
            // Auto-simplify buffer output with adaptive tolerance based on buffer distance
            // Tolerance scales with distance (1% of buffer distance) for effective vertex reduction
            // Use simplifyTolerance: 0 to disable, or specify custom tolerance
            const defaultTolerance = Math.abs(input.distance) * 0.01;
            const tolerance = input.simplifyTolerance ?? defaultTolerance;
            
            if (tolerance < 0) {
              throw new ValidationError(
                `Invalid simplifyTolerance: '${tolerance}'. Simplify tolerance must be non-negative.`,
                "VALIDATION_ERROR"
              );
            }

            const finalGeom =
              tolerance > 0
                ? `Simplify(${bufferGeom}, ?)`
                : bufferGeom;
            query = `SELECT AsText(${finalGeom}) as result`;
            queryParams.push(input.geometry1, input.srid, input.distance);
            if (tolerance > 0) {
              queryParams.push(tolerance);
            }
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
              throw new ValidationError(
                `Invalid distance: '${input.distance}'. Simplify tolerance must be non-negative.`,
                "VALIDATION_ERROR"
              );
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
        const wktResult = rowStringOrNull(result.rows?.[0], "result");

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
            const g1Trunc = input.geometry1.length > 50 ? input.geometry1.substring(0, 50) + "..." : input.geometry1;
            const errorMsg = binaryOps.includes(input.operation)
              ? `Invalid geometry: Could not parse '${g1Trunc}' or '${input.geometry2 && input.geometry2.length > 50 ? input.geometry2.substring(0, 50) + "..." : input.geometry2}' as WKT`
              : `Invalid geometry: '${g1Trunc}' could not be parsed as WKT`;

            throw new ValidationError(
              errorMsg,
              "VALIDATION_ERROR"
            );
          }

          // If geometries are valid but result is null, it's a valid empty result (e.g., disjoint intersection, negative buffer shrinking to nothing)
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
