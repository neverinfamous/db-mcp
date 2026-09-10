/**
 * SpatiaLite Core Tool Implementations
 *
 * Core SpatiaLite tool creator functions:
 * - sqlite_spatialite_load
 * - sqlite_spatialite_create_table
 * - sqlite_spatialite_query
 * - sqlite_spatialite_index
 *
 * Analysis, transform, and import tools are in analysis.ts.
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  validateIdentifier,
} from "../../../../utils/index.js";
import {
  SpatialIndexSchema,
  VALID_INDEX_ACTIONS,
} from "./schemas.js";
import {
  ensureSpatialite,
} from "./loader.js";
import {
  SpatialiteIndexOutputSchema,
} from "../../../sqlite/schemas/index.js";

/**
 * Spatial index management
 */
export function createSpatialIndexTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_index",
    description:
      "Create, drop, or check spatial R-Tree index on geometry column.",
    group: "geo",
    inputSchema: SpatialIndexSchema,
    outputSchema: SpatialiteIndexOutputSchema,
    requiredScopes: ["write"],
    annotations: write("SpatiaLite Index"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = SpatialIndexSchema.parse(params);

        ensureSpatialite(adapter);

        // Validate names
        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.tableName);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid identifier",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Handler-level enum validation (schema uses z.string() to avoid silent coercion)
        if (
          !VALID_INDEX_ACTIONS.some((action) => action === input.action)
        ) {
          return {
            success: false,
            error: `Invalid action: '${input.action.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Validate geometry column name (CWE-89 remediation — M-1a)
        try {
          validateIdentifier(input.geometryColumn);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid identifier",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Validate table exists before attempting index operations
        const tableCheck = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
          [input.tableName],
        );
        if (!tableCheck.rows || tableCheck.rows.length === 0) {
          return {
            success: false,
            error: `Table '${input.tableName}' does not exist`,
            code: "TABLE_NOT_FOUND",
            category: "resource" as const,
            suggestion:
              "Table not found. Run sqlite_list_tables to see available tables.",
            recoverable: false,
          };
        }

        // Helper: get geometry column info
        const getGeoColumn = async (): Promise<Record<string, unknown> | undefined> => {
          const check = await adapter.executeReadQuery(
            `SELECT spatial_index_enabled FROM geometry_columns WHERE LOWER(f_table_name) = LOWER(?) AND LOWER(f_geometry_column) = LOWER(?)`,
            [input.tableName, input.geometryColumn]
          );
          return check.rows?.[0];
        };

        const geoCol = await getGeoColumn();
        if (!geoCol) {
          return {
            success: false,
            error: `Geometry column '${input.geometryColumn}' not found in table '${input.tableName}' or not registered as a spatial column`,
            code: "COLUMN_NOT_FOUND",
            category: "resource" as const,
            suggestion: "Ensure the column exists and was created as a spatial geometry column.",
            recoverable: false,
          };
        }

        const indexExists = (): boolean => {
          const val = geoCol["spatial_index_enabled"];
          return val === 1 || val === "1";
        };

        switch (input.action) {
          case "create": {
            if (indexExists()) {
              return {
                success: true,
                message: `Spatial index already exists on ${input.tableName}.${input.geometryColumn}`,
                alreadyExists: true,
                action: "create",
              };
            }
            // NOTE: CreateSpatialIndex is a SELECT function, must use executeReadQuery
            const createRes = await adapter.executeReadQuery(
              `SELECT CreateSpatialIndex('${input.tableName}', '${input.geometryColumn}') as res`,
            );
            if (createRes.rows?.[0]?.["res"] === 0) {
              return {
                success: false,
                error: `Failed to create spatial index on ${input.tableName}.${input.geometryColumn}`,
                code: "SPATIAL_INDEX_CREATE_FAILED",
                category: "internal",
                recoverable: false,
              };
            }
            return {
              success: true,
              message: `Spatial index created on ${input.tableName}.${input.geometryColumn}`,
              action: "create",
            };
          }

          case "drop": {
            if (!(indexExists())) {
              return {
                success: true,
                message: `No spatial index exists on ${input.tableName}.${input.geometryColumn}`,
                alreadyDropped: true,
                action: "drop",
              };
            }
            // NOTE: DisableSpatialIndex is a SELECT function, must use executeReadQuery
            const dropRes = await adapter.executeReadQuery(
              `SELECT DisableSpatialIndex('${input.tableName}', '${input.geometryColumn}') as res`,
            );
            if (dropRes.rows?.[0]?.["res"] === 0) {
              return {
                success: false,
                error: `Failed to drop spatial index on ${input.tableName}.${input.geometryColumn}`,
                code: "SPATIAL_INDEX_DROP_FAILED",
                category: "internal",
                recoverable: false,
              };
            }
            return {
              success: true,
              message: `Spatial index dropped from ${input.tableName}.${input.geometryColumn}`,
              action: "drop",
            };
          }

          case "check": {
            const hasIndex = indexExists();
            if (!hasIndex) {
              return {
                success: true,
                message: "No spatial index found",
                action: "check",
                indexed: false,
              };
            }
            const checkResult = await adapter.executeReadQuery(
              `SELECT CheckSpatialIndex('${input.tableName}', '${input.geometryColumn}')`,
            );
            const checkValue = checkResult.rows?.[0];
            const rawResult =
              checkValue != null ? Object.values(checkValue)[0] : null;

            // CheckSpatialIndex returns: 1 = valid, 0 = invalid, null = inconclusive
            // null is common in SpatiaLite 5.x and means the check couldn't be performed
            if (rawResult === 1) {
              return {
                success: true,
                message: "Spatial index is valid",
                action: "check",
                indexed: true,
                valid: true,
              };
            } else if (rawResult === 0) {
              return {
                success: true,
                message:
                  "Spatial index exists but is invalid (rebuild recommended)",
                action: "check",
                indexed: true,
                valid: false,
              };
            } else {
              return {
                success: true,
                message:
                  "Spatial index exists (validation inconclusive — common in SpatiaLite 5.x)",
                action: "check",
                indexed: true,
                valid: null,
              };
            }
          }

          default:
            return {
              success: false,
              error: `Invalid action: '${input.action.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
