/**
 * SpatiaLite Analysis & Import Tool Implementations
 *
 * Spatial analysis, geometry transforms, and data import tools.
 * - sqlite_spatialite_analyze
 * - sqlite_spatialite_transform
 * - sqlite_spatialite_import
 */

import type {
    RequestContext,
    ToolDefinition,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
    sanitizeIdentifier,
    validateIdentifier,
} from "../../../../utils/index.js";
import {
    SpatialiteAnalyzeOutputSchema,
} from "../../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { ensureSpatialite } from "./loader.js";
import {
    SpatialAnalysisSchema,
    VALID_ANALYSIS_TYPES,
} from "./schemas.js";

/**
 * Spatial analysis
 */
export function createSpatialAnalysisTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_analyze",
    description:
      "Perform spatial analysis: nearest neighbor, point in polygon, distance matrix. For point_in_polygon, sourceTable should contain POINTs and targetTable should contain POLYGONs.",
    group: "geo",
    inputSchema: SpatialAnalysisSchema,
    outputSchema: SpatialiteAnalyzeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Analyze"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = SpatialAnalysisSchema.parse(params);

        ensureSpatialite(adapter);

        // Handler-level enum validation (schema uses z.string() to avoid SDK raw MCP errors)
        if (
          !(VALID_ANALYSIS_TYPES as readonly string[]).includes(
            input.analysisType,
          )
        ) {
          return {
            success: false,
            error: `Invalid analysisType: '${input.analysisType}'. Must be one of: ${VALID_ANALYSIS_TYPES.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.sourceTable);
        } catch {
          return {
            success: false,
            error: `Invalid source table name: '${input.sourceTable}'`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }
        if (input.targetTable) {
          try {
            validateIdentifier(input.targetTable);
          } catch {
            return {
              success: false,
              error: `Invalid target table name: '${input.targetTable}'`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
        }
        // Validate geometry column name
        try {
          validateIdentifier(input.geometryColumn);
        } catch {
          return {
            success: false,
            error: `Invalid geometry column name: '${input.geometryColumn}'`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        let query: string;
        switch (input.analysisType) {
          case "spatial_extent": {
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const srcTable = sanitizeIdentifier(input.sourceTable);
            query = `SELECT
              MbrMinX(Extent(${geomCol})) as min_x,
              MbrMinY(Extent(${geomCol})) as min_y,
              MbrMaxX(Extent(${geomCol})) as max_x,
              MbrMaxY(Extent(${geomCol})) as max_y,
              COUNT(*) as feature_count
            FROM ${srcTable}`;
            break;
          }

          case "nearest_neighbor": {
            if (!input.targetTable) {
              return {
                success: false,
                error:
                  "Missing required parameter 'targetTable' for nearest neighbor analysis",
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const tgtTable = sanitizeIdentifier(input.targetTable);
            // Exclude self-matches when tables are the same and excludeSelf is true
            const sameTable = input.sourceTable === input.targetTable;
            const selfFilter =
              sameTable && input.excludeSelf ? "WHERE s.id != t.id" : "";
            // Conditionally include WKT geometry based on includeGeometry param
            const geomColumns = input.includeGeometry
              ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${geomCol}) as target_geom`
              : "";
            query = `SELECT
              s.id as source_id, t.id as target_id,
              ST_Distance(s.${geomCol}, t.${geomCol}) as distance${geomColumns}
            FROM ${srcTable} s, ${tgtTable} t
            ${selfFilter}
            ORDER BY distance LIMIT ${input.limit}`;
            break;
          }

          case "point_in_polygon": {
            if (!input.targetTable) {
              return {
                success: false,
                error:
                  "Missing required parameter 'targetTable' for point in polygon analysis",
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const tgtTable = sanitizeIdentifier(input.targetTable);
            // Conditionally include WKT geometry based on includeGeometry param
            const geomCols = input.includeGeometry
              ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${geomCol}) as target_geom`
              : "";
            query = `SELECT
              s.id as source_id, t.id as target_id${geomCols}
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ST_Within(s.${geomCol}, t.${geomCol})
            LIMIT ${input.limit}`;
            break;
          }

          case "distance_matrix": {
            const dmTarget = input.targetTable ?? input.sourceTable;
            const dmSameTable = dmTarget === input.sourceTable;
            const dmFilter = dmSameTable ? "WHERE a.id < b.id" : "";
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const dmTgtTable = sanitizeIdentifier(dmTarget);
            query = `SELECT a.id as id1, b.id as id2,
              ST_Distance(a.${geomCol}, b.${geomCol}) as distance
            FROM ${srcTable} a, ${dmTgtTable} b
            ${dmFilter}
            ORDER BY distance LIMIT ${input.limit}`;
            break;
          }

          default:
            // Unreachable — handler-level validation above catches invalid values
            query = "SELECT 1";
        }

        const result = await adapter.executeReadQuery(query, queryParams);

        return {
          success: true,
          analysisType: input.analysisType,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
