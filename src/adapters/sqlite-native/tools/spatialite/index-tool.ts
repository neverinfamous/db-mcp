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
import { formatHandlerError, ValidationError, ResourceNotFoundError, InternalError } from "../../../../utils/errors/index.js";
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
          throw new ValidationError(
            e instanceof Error ? e.message : "Invalid identifier",
            "VALIDATION_ERROR"
          );
        }

        const normalizedAction = input.action.toLowerCase().trim();

        // Handler-level enum validation (schema uses z.string() to avoid silent coercion)
        if (
          !VALID_INDEX_ACTIONS.some((action) => action === normalizedAction)
        ) {
          throw new ValidationError(
            `Invalid action: '${input.action.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
            "VALIDATION_ERROR"
          );
        }

        // Validate geometry column name (CWE-89 remediation — M-1a)
        try {
          validateIdentifier(input.geometryColumn);
        } catch (e) {
          throw new ValidationError(
            e instanceof Error ? e.message : "Invalid identifier",
            "VALIDATION_ERROR"
          );
        }

        // Validate table exists before attempting index operations
        const tableCheck = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name) = LOWER(?)`,
          [input.tableName],
        );
        if (!tableCheck.rows || tableCheck.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.tableName}' does not exist`,
            "TABLE_NOT_FOUND"
          );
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
          throw new ResourceNotFoundError(
            `Geometry column '${input.geometryColumn}' not found in table '${input.tableName}' or not registered as a spatial column`,
            "COLUMN_NOT_FOUND"
          );
        }

        const indexExists = (): boolean => {
          const val = geoCol["spatial_index_enabled"];
          return val === 1 || val === "1";
        };

        switch (normalizedAction) {
          case "create": {
            if (indexExists()) {
              return {
                success: true,
                message: `Spatial index already exists on ${input.tableName}.${input.geometryColumn}`,
                alreadyExists: true,
                action: "create",
                indexed: true,
              };
            }
            // NOTE: CreateSpatialIndex is a SELECT function, must use executeReadQuery
            const createRes = await adapter.executeReadQuery(
              `SELECT CreateSpatialIndex(?, ?) as res`,
              [input.tableName, input.geometryColumn]
            );
            if (createRes.rows?.[0]?.["res"] === 0) {
              throw new InternalError(
                `Failed to create spatial index on ${input.tableName}.${input.geometryColumn}`,
                "SPATIAL_INDEX_CREATE_FAILED"
              );
            }
            // Invalidate schema cache because CreateSpatialIndex creates triggers and virtual tables (DDL)
            adapter.clearSchemaCache();
            adapter.emit("schemaChanged");
            return {
              success: true,
              message: `Spatial index created on ${input.tableName}.${input.geometryColumn}`,
              action: "create",
              indexed: true,
            };
          }

          case "drop": {
            if (!(indexExists())) {
              return {
                success: true,
                message: `No spatial index exists on ${input.tableName}.${input.geometryColumn}`,
                alreadyDropped: true,
                action: "drop",
                indexed: false,
              };
            }
            // NOTE: DisableSpatialIndex is a SELECT function, must use executeReadQuery
            const dropRes = await adapter.executeReadQuery(
              `SELECT DisableSpatialIndex(?, ?) as res`,
              [input.tableName, input.geometryColumn]
            );
            if (dropRes.rows?.[0]?.["res"] === 0) {
              throw new InternalError(
                `Failed to drop spatial index on ${input.tableName}.${input.geometryColumn}`,
                "SPATIAL_INDEX_DROP_FAILED"
              );
            }
            
            // Also drop the underlying virtual table to reclaim space and fully remove the index
            const virtualTableName = `idx_${input.tableName}_${input.geometryColumn}`;
            try {
              // Ignore errors if table doesn't exist or is locked
              await adapter.executeWriteQuery(`DROP TABLE IF EXISTS "${virtualTableName}"`);
            } catch {
              // Silently ignore
            }

            // Invalidate schema cache because DisableSpatialIndex drops triggers and virtual tables (DDL)
            adapter.clearSchemaCache();
            adapter.emit("schemaChanged");
            return {
              success: true,
              message: `Spatial index dropped from ${input.tableName}.${input.geometryColumn}`,
              action: "drop",
              indexed: false,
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
              `SELECT CheckSpatialIndex(?, ?)`,
              [input.tableName, input.geometryColumn]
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
            throw new ValidationError(
              `Invalid action: '${input.action.substring(0, 50)}'. Must be one of: ${VALID_INDEX_ACTIONS.join(", ")}`,
              "VALIDATION_ERROR"
            );
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
