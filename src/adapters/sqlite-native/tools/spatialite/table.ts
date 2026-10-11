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
  sanitizeIdentifier,
} from "../../../../utils/index.js";
import {
  CreateSpatialTableSchema,
  VALID_GEOMETRY_TYPES,
  VALID_COLUMN_TYPES,
} from "./schemas.js";
import {
  ensureSpatialite,
} from "./loader.js";
import {
  SpatialiteCreateTableOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { rowString, rowNumber } from "../../../../utils/row-accessors.js";

/**
 * Create spatial table
 */
export function createSpatialTableTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_create_table",
    description:
      "Create a spatial table with geometry column using SpatiaLite.",
    group: "geo",
    inputSchema: CreateSpatialTableSchema,
    outputSchema: SpatialiteCreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: write("SpatiaLite Create Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateSpatialTableSchema.parse(params);
        //       let queryParams: unknown[] = [];
        ensureSpatialite(adapter);

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(input.tableName);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid table name",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        const geometryType = input.geometryType.trim().toUpperCase();
        if (!(VALID_GEOMETRY_TYPES as readonly string[]).includes(geometryType)) {
          return {
            success: false,
            error: `Invalid geometry type: '${input.geometryType.substring(0, 50)}'. Must be one of: ${VALID_GEOMETRY_TYPES.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Validate geometry column name (CWE-89 remediation — M-1a)
        try {
          validateIdentifier(input.geometryColumn);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid geometry column name",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        if (input.geometryColumn.toLowerCase() === "id") {
          return {
            success: false,
            error: "Geometry column cannot be named 'id' as it is reserved for the primary key.",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Validate dimension
        const validDimensions = ["XY", "XYZ", "XYM", "XYZM", "2D", "3D"];
        let dimension = input.dimension.trim().toUpperCase();
        if (!validDimensions.includes(dimension)) {
          return {
            success: false,
            error: `Invalid dimension: '${input.dimension.substring(0, 50)}'. Must be one of: ${validDimensions.join(", ")}`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }
        
        // Normalize 2D/3D to XY/XYZ because AddGeometryColumn only accepts XY/XYZ/XYM/XYZM
        if (dimension === "2D") dimension = "XY";
        if (dimension === "3D") dimension = "XYZ";

        // Check if table already exists (case-insensitive to match SQLite behavior)
        const existsCheck = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [input.tableName],
        );
        const alreadyExists =
          existsCheck.rows != null && existsCheck.rows.length > 0;

        // Check spatial metadata
        const spatialCheck = await adapter.executeReadQuery(
          `SELECT f_table_name, f_geometry_column, geometry_type, srid FROM geometry_columns WHERE LOWER(f_table_name)=LOWER(?)`,
          [input.tableName],
        );
        const spatialRows = spatialCheck.rows;

        if (alreadyExists) {
          if (spatialRows && spatialRows.length > 0) {
            let matchedRow = null;
            const existingGeomCols = [];
            
            // Search for the requested geometry column among all geometry columns
            for (const row of spatialRows) {
              const geomCol = rowString(row, "f_geometry_column");
              existingGeomCols.push(geomCol);
              if (geomCol.toLowerCase() === input.geometryColumn.toLowerCase()) {
                matchedRow = row;
                break;
              }
            }
            
            if (matchedRow) {
              const existingSrid = rowNumber(matchedRow, "srid");
              const typeInt = rowNumber(matchedRow, "geometry_type");
              const baseType = typeInt % 1000;
              const GEOMETRY_TYPE_MAP: Record<number, string> = {
                0: "GEOMETRY", 1: "POINT", 2: "LINESTRING", 3: "POLYGON",
                4: "MULTIPOINT", 5: "MULTILINESTRING", 6: "MULTIPOLYGON", 7: "GEOMETRYCOLLECTION"
              };
              const existingGeomType = GEOMETRY_TYPE_MAP[baseType] || "UNKNOWN";
              
              let existingDim = "XY";
              if (typeInt >= 1000 && typeInt < 2000) existingDim = "XYZ";
              else if (typeInt >= 2000 && typeInt < 3000) existingDim = "XYM";
              else if (typeInt >= 3000 && typeInt < 4000) existingDim = "XYZM";
              
              const normalizeDim = (d: string): string => d === "2D" ? "XY" : d === "3D" ? "XYZ" : d;
              
              if (existingSrid !== input.srid) {
                return {
                  success: false,
                  error: `Table '${input.tableName}' already exists with SRID ${existingSrid} for column '${input.geometryColumn}', which differs from requested SRID ${input.srid}.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }

              if (existingGeomType !== geometryType && existingGeomType !== "GEOMETRY") {
                return {
                  success: false,
                  error: `Table '${input.tableName}' already exists with geometry type ${existingGeomType} for column '${input.geometryColumn}', which differs from requested type ${geometryType}.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }
              
              if (normalizeDim(existingDim) !== normalizeDim(dimension) && existingGeomType !== "GEOMETRY") {
                return {
                  success: false,
                  error: `Table '${input.tableName}' already exists with dimension ${existingDim} for column '${input.geometryColumn}', which differs from requested dimension ${dimension}.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }
              
              // Verify the geometry column ACTUALLY exists on the table
              // (If a column was dropped manually without DiscardGeometryColumn, metadata is orphaned)
              const pragmaCheck = await adapter.executeReadQuery(
                `SELECT name FROM pragma_table_info(?) WHERE LOWER(name) = LOWER(?)`,
                [input.tableName, input.geometryColumn]
              );
              if (!pragmaCheck.rows || pragmaCheck.rows.length === 0) {
                return {
                  success: false,
                  error: `Table '${input.tableName}' exists and has orphaned spatial metadata for column '${input.geometryColumn}'. Please clean up geometry_columns first.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }

              return {
                success: true,
                message: `Spatial table '${input.tableName}' already exists`,
                alreadyExists: true,
                tableName: input.tableName,
                geometryColumn: input.geometryColumn,
                srid: existingSrid,
              };
            } else {
              return {
                success: false,
                error: `Table '${input.tableName}' already exists with geometry column(s) '${existingGeomCols.join(", ")}', which differs from requested '${input.geometryColumn}'.`,
                code: "VALIDATION_ERROR",
                category: "validation" as const,
                recoverable: false,
              };
            }
          } else {
            return {
              success: false,
              error: `Table '${input.tableName}' already exists but is not a spatial table.`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
        } else if (spatialRows && spatialRows.length > 0) {
          return {
            success: false,
            error: `Table '${input.tableName}' does not exist, but orphaned spatial metadata was found in geometry_columns. Please clean up geometry_columns first.`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Build column definitions
        const columns = ["id INTEGER PRIMARY KEY AUTOINCREMENT"];
        const seenColumns = new Set<string>();
        seenColumns.add("id");
        seenColumns.add(input.geometryColumn.toLowerCase());
        
        for (const col of input.additionalColumns) {
          const lowerName = col.name.toLowerCase();
          if (seenColumns.has(lowerName)) {
            return {
              success: false,
              error: `Additional column name '${col.name}' is a duplicate or conflicts with reserved names.`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
          seenColumns.add(lowerName);
          try {
            validateIdentifier(col.name);
          } catch (e) {
            return {
              success: false,
              error: e instanceof Error ? e.message : "Invalid column name",
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
          
          const colTypeRaw = col.type.trim().toUpperCase();
          const typeMatch = /^([A-Z]+)\s*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/.exec(colTypeRaw);
          const baseType = typeMatch?.[1] ?? "";
          
          if (!typeMatch || !(VALID_COLUMN_TYPES as readonly string[]).includes(baseType)) {
            return {
              success: false,
              error: `Invalid column type: '${col.type.substring(0, 50)}'. Must be a valid type (e.g., ${VALID_COLUMN_TYPES.join(", ")}) optionally with size/precision.`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
          
          columns.push(`${sanitizeIdentifier(col.name)} ${colTypeRaw}`);
        }

        // Ensure atomicity
        adapter.beginTransaction();
        try {
          // Create base table
          await adapter.executeWriteQuery(
            `CREATE TABLE ${sanitizeIdentifier(input.tableName)} (${columns.join(", ")})`,
          );

          // Add geometry column using SpatiaLite
          // NOTE: AddGeometryColumn is a SELECT function, must use executeReadQuery
          const addResult = await adapter.executeReadQuery(
            `SELECT AddGeometryColumn('${input.tableName}', '${input.geometryColumn}', ${input.srid}, '${geometryType}', '${dimension}') as res`,
          );
          
          const successVal = addResult.rows?.[0]?.["res"];
          if (successVal === 0) {
            adapter.rollbackTransaction();
            return {
              success: false,
              error: `Failed to create geometry column '${input.geometryColumn}'. Table creation rolled back.`,
              code: "SPATIALITE_CREATE_FAILED",
              category: "internal" as const,
              recoverable: false,
            };
          }

          // Verify the geometry column was created
          const verifyResult = await adapter.executeReadQuery(
            `SELECT name FROM pragma_table_info('${input.tableName}') WHERE name = '${input.geometryColumn}'`,
          );
          if (!verifyResult.rows || verifyResult.rows.length === 0) {
            adapter.rollbackTransaction();
            return {
              success: false,
              error: `Failed to verify geometry column '${input.geometryColumn}'.`,
              code: "SPATIALITE_CREATE_FAILED",
              category: "internal" as const,
              recoverable: false,
            };
          }
          
          adapter.commitTransaction();
        } catch (e) {
          adapter.rollbackTransaction();
          throw e;
        }

        return {
          success: true,
          message: `Spatial table '${input.tableName}' created`,
          tableName: input.tableName,
          geometryColumn: input.geometryColumn,
          geometryType: geometryType,
          dimension: dimension,
          srid: input.srid,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
