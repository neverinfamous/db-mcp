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
      "Perform spatial analysis: nearest neighbor, point in polygon, distance matrix, spatial_extent. For point_in_polygon, sourceTable should contain POINTs and targetTable should contain POLYGONs.",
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
          !VALID_ANALYSIS_TYPES.some((type) => type === input.analysisType)
        ) {
          return {
            success: false,
            error: `Invalid analysisType: '${input.analysisType.substring(0, 50)}'. Must be one of: ${VALID_ANALYSIS_TYPES.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.sourceTable);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid identifier",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }
        if (input.targetTable) {
          try {
            validateIdentifier(input.targetTable);
          } catch (e) {
            return {
              success: false,
              error: e instanceof Error ? e.message : "Invalid identifier",
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
        }
        // Validate geometry column name
        try {
          validateIdentifier(input.geometryColumn);
          if (input.targetGeometryColumn) {
            validateIdentifier(input.targetGeometryColumn);
          }
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid identifier",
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
            const nnTarget = input.targetTable ?? input.sourceTable;
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const tgtGeomCol = input.targetGeometryColumn ? sanitizeIdentifier(input.targetGeometryColumn) : geomCol;
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const tgtTable = sanitizeIdentifier(nnTarget);
            // Exclude self-matches when tables are the same and excludeSelf is true
            const sameTable = input.sourceTable.toLowerCase() === nnTarget.toLowerCase();
            const selfFilter =
              sameTable && input.excludeSelf ? "WHERE s.rowid != t.rowid" : "";
            // Conditionally include WKT geometry based on includeGeometry param
            const geomColumns = input.includeGeometry
              ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
              : "";
            const baseFilter = `ST_Distance(s.${geomCol}, t.${tgtGeomCol}) IS NOT NULL`;
            const combinedFilter = selfFilter ? `${selfFilter} AND ${baseFilter}` : `WHERE ${baseFilter}`;
            query = `SELECT
              s.rowid as source_id, t.rowid as target_id,
              ST_Distance(s.${geomCol}, t.${tgtGeomCol}) as distance${geomColumns}
            FROM ${srcTable} s, ${tgtTable} t
            ${combinedFilter}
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
            const tgtGeomCol = input.targetGeometryColumn ? sanitizeIdentifier(input.targetGeometryColumn) : geomCol;
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const tgtTable = sanitizeIdentifier(input.targetTable);
            // Conditionally include WKT geometry based on includeGeometry param
            const geomCols = input.includeGeometry
              ? `, AsText(s.${geomCol}) as source_geom, AsText(t.${tgtGeomCol}) as target_geom`
              : "";
            query = `SELECT
              s.rowid as source_id, t.rowid as target_id${geomCols}
            FROM ${srcTable} s, ${tgtTable} t
            WHERE ST_Within(s.${geomCol}, t.${tgtGeomCol}) = 1
            LIMIT ${input.limit}`;
            break;
          }

          case "distance_matrix": {
            const dmTarget = input.targetTable ?? input.sourceTable;
            const dmSameTable = dmTarget.toLowerCase() === input.sourceTable.toLowerCase();
            const dmFilter = dmSameTable && input.excludeSelf ? "WHERE a.rowid != b.rowid" : "";
            const geomCol = sanitizeIdentifier(input.geometryColumn);
            const tgtGeomCol = input.targetGeometryColumn ? sanitizeIdentifier(input.targetGeometryColumn) : geomCol;
            const srcTable = sanitizeIdentifier(input.sourceTable);
            const dmTgtTable = sanitizeIdentifier(dmTarget);
            const geomCols = input.includeGeometry
              ? `, AsText(a.${geomCol}) as source_geom, AsText(b.${tgtGeomCol}) as target_geom`
              : "";
            const baseDmFilter = `ST_Distance(a.${geomCol}, b.${tgtGeomCol}) IS NOT NULL`;
            const combinedDmFilter = dmFilter ? `${dmFilter} AND ${baseDmFilter}` : `WHERE ${baseDmFilter}`;
            query = `SELECT a.rowid as id1, b.rowid as id2,
              ST_Distance(a.${geomCol}, b.${tgtGeomCol}) as distance${geomCols}
            FROM ${srcTable} a, ${dmTgtTable} b
            ${combinedDmFilter}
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
