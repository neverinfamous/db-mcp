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
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  validateIdentifier,
  sanitizeIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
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
import { resolveAliases } from "../../../sqlite/types.js";
import { rowString, rowNumber, rowNumberOrNull } from "../../../../utils/row-accessors.js";

const RESERVED_SPATIAL_COLUMNS = new Set(["id", "rowid", "_rowid_", "oid"]);

function normalizeSpatialTableName(raw: string): string {
  let trimmed = raw.trim().replace(/\s*\.\s*/g, ".");
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const tbl = parsedRef.table.trim();
      const unquotedTbl = unquoteIdentifier(tbl);
      return unquotedTbl !== tbl && unquotedTbl.trim() !== ""
        ? unquotedTbl
        : tbl;
    }
    return trimmed;
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}

function normalizeSpatialColumnName(raw: string, tableName: string): string {
  let trimmed = raw.trim().replace(/\s*\.\s*/g, ".");
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const innerRef = parseTableReference(parsedRef.table.trim());
      if (innerRef.schema?.trim().toLowerCase() === tableName.toLowerCase()) {
        const col = innerRef.table.trim();
        const unquotedCol = unquoteIdentifier(col);
        return unquotedCol !== col && unquotedCol.trim() !== ""
          ? unquotedCol
          : col;
      }
    }
    if (parsedRef.schema.trim().toLowerCase() === tableName.toLowerCase()) {
      const col = parsedRef.table.trim();
      const unquotedCol = unquoteIdentifier(col);
      return unquotedCol !== col && unquotedCol.trim() !== ""
        ? unquotedCol
        : col;
    }
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}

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
        const aliased = resolveAliases(params, {
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          geomColumn: "geometryColumn",
          column: "geometryColumn",
          col: "geometryColumn",
          geom: "geometryColumn",
          geometry: "geometryColumn",
          type: "geometryType",
          geomType: "geometryType",
          epsg: "srid",
          crs: "srid",
          srs: "srid",
          dim: "dimension",
          dims: "dimension",
          dimensions: "dimension",
          coordDimension: "dimension",
          columns: "additionalColumns",
          extraColumns: "additionalColumns",
          fields: "additionalColumns",
        });
        if (isRecord(aliased)) {
          const rawSchema =
            aliased["schema"] ??
            aliased["database"] ??
            aliased["db"] ??
            aliased["alias"];
          if (typeof rawSchema === "string") {
            const trimmedSchema = rawSchema.trim();
            if (trimmedSchema === "") {
              throw new ValidationError(
                `Invalid identifier: schema cannot be empty.`,
                "VALIDATION_ERROR",
              );
            }
            const normSchema = unquoteIdentifier(trimmedSchema)
              .trim()
              .toLowerCase();
            if (normSchema === "") {
              throw new ValidationError(
                `Invalid identifier: schema cannot be empty.`,
                "VALIDATION_ERROR",
              );
            }
            if (normSchema !== "main") {
              throw new ValidationError(
                `Invalid identifier "${trimmedSchema}": SpatiaLite spatial tables are only supported in the 'main' schema.`,
                "VALIDATION_ERROR",
              );
            }
          }
        }
        const input = CreateSpatialTableSchema.parse(aliased);

        ensureSpatialite(adapter);

        const tableName = normalizeSpatialTableName(input.tableName);
        const parsedTableRef = parseTableReference(tableName);
        if (
          parsedTableRef.schema !== undefined &&
          parsedTableRef.schema.toLowerCase() !== "main"
        ) {
          throw new ValidationError(
            `Invalid identifier "${tableName}": SpatiaLite spatial tables are only supported in the 'main' schema.`,
            "VALIDATION_ERROR",
          );
        }
        const geometryColumn = normalizeSpatialColumnName(
          input.geometryColumn,
          tableName,
        );

        // Use canonical identifier validation (CWE-89 remediation)
        try {
          validateIdentifier(tableName);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid table name",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        const geometryType = unquoteIdentifier(input.geometryType.trim())
          .trim()
          .toUpperCase();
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
          validateIdentifier(geometryColumn);
        } catch (e) {
          return {
            success: false,
            error: e instanceof Error ? e.message : "Invalid geometry column name",
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        if (RESERVED_SPATIAL_COLUMNS.has(geometryColumn.toLowerCase())) {
          return {
            success: false,
            error: `Geometry column cannot be named '${geometryColumn}' as it is reserved for the primary key or SQLite rowid.`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Validate dimension
        const validDimensions = ["XY", "XYZ", "XYM", "XYZM", "2D", "3D"];
        let dimension = unquoteIdentifier(input.dimension.trim())
          .trim()
          .toUpperCase();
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

        // Validate and build additional column definitions early
        const columns = ["id INTEGER PRIMARY KEY AUTOINCREMENT"];
        const seenColumns = new Set<string>(RESERVED_SPATIAL_COLUMNS);
        seenColumns.add(geometryColumn.toLowerCase());
        
        for (const col of input.additionalColumns) {
          const colName = normalizeSpatialColumnName(col.name, tableName);
          const lowerName = colName.toLowerCase();
          if (seenColumns.has(lowerName)) {
            return {
              success: false,
              error: `Additional column name '${colName}' is a duplicate or conflicts with reserved names.`,
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
          seenColumns.add(lowerName);
          try {
            validateIdentifier(colName);
          } catch (e) {
            return {
              success: false,
              error: e instanceof Error ? e.message : "Invalid column name",
              code: "VALIDATION_ERROR",
              category: "validation" as const,
              recoverable: false,
            };
          }
          
          const colTypeRaw = unquoteIdentifier(col.type.trim())
            .trim()
            .toUpperCase()
            .replace(/^DOUBLE\s+PRECISION\b/, "DOUBLE")
            .replace(/^CHARACTER\s+VARYING\b/, "VARCHAR");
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
          
          columns.push(`${sanitizeIdentifier(colName)} ${colTypeRaw}`);
        }

        // Check if table or view already exists in main schema (case-insensitive to match SQLite behavior)
        const existsCheck = await adapter.executeReadQuery(
          `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
          [tableName],
        );
        const alreadyExists =
          existsCheck.rows != null && existsCheck.rows.length > 0;
        const existingObjType = rowString(existsCheck.rows?.[0], "type", "table");

        if (alreadyExists && existingObjType === "view") {
          return {
            success: false,
            error: `Cannot create spatial table '${tableName}' because a view already exists with that name.`,
            code: "VIEW_ALREADY_EXISTS",
            category: "resource" as const,
            suggestion: "Drop the existing view first or choose a different table name.",
            recoverable: false,
          };
        }

        // Check spatial metadata
        const spatialCheck = await adapter.executeReadQuery(
          `SELECT f_table_name, f_geometry_column, geometry_type, srid FROM geometry_columns WHERE LOWER(f_table_name)=LOWER(?)`,
          [tableName],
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
              if (geomCol.toLowerCase() === geometryColumn.toLowerCase()) {
                matchedRow = row;
                break;
              }
            }
            
            if (matchedRow) {
              // Verify the geometry column ACTUALLY exists on the main table
              // (If a column was dropped manually without DiscardGeometryColumn, metadata is orphaned)
              const pragmaCheck = await adapter.executeReadQuery(
                `SELECT name FROM pragma_table_info(?, 'main') WHERE LOWER(name) = LOWER(?)`,
                [tableName, geometryColumn]
              );
              if (!pragmaCheck.rows || pragmaCheck.rows.length === 0) {
                return {
                  success: false,
                  error: `Table '${tableName}' exists and has orphaned spatial metadata for column '${geometryColumn}'. Please clean up geometry_columns first.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  recoverable: false,
                };
              }

              const existingSrid = rowNumber(matchedRow, "srid");
              const rawTypeInt = rowNumberOrNull(matchedRow, "geometry_type");
              const typeInt = rawTypeInt ?? 1;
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
                return formatHandlerError(
                  new Error(
                    `Table '${tableName}' already exists with SRID ${existingSrid} for column '${geometryColumn}', which differs from requested SRID ${input.srid}.`,
                  ),
                );
              }

              if (rawTypeInt !== null && existingGeomType !== geometryType) {
                return formatHandlerError(
                  new Error(
                    `Table '${tableName}' already exists with geometry type ${existingGeomType} for column '${geometryColumn}', which differs from requested type ${geometryType}.`,
                  ),
                );
              }
              
              if (rawTypeInt !== null && normalizeDim(existingDim) !== normalizeDim(dimension)) {
                return formatHandlerError(
                  new Error(
                    `Table '${tableName}' already exists with dimension ${existingDim} for column '${geometryColumn}', which differs from requested dimension ${dimension}.`,
                  ),
                );
              }

              if (input.additionalColumns.length > 0) {
                const allColsCheck = await adapter.executeReadQuery(
                  `SELECT name FROM pragma_table_info(?, 'main')`,
                  [tableName],
                );
                const existingColNames = new Set(
                  (allColsCheck.rows ?? []).map((r) =>
                    rowString(r, "name").toLowerCase(),
                  ),
                );
                if (existingColNames.size > 1) {
                  const missingCols = input.additionalColumns
                    .map((c) => normalizeSpatialColumnName(c.name, tableName))
                    .filter((cName) => !existingColNames.has(cName.toLowerCase()));
                  if (missingCols.length > 0) {
                    return formatHandlerError(
                      new Error(
                        `Table '${tableName}' already exists without requested column(s) '${missingCols.join(", ")}'.`,
                      ),
                    );
                  }
                }
              }

              return {
                success: true,
                message: `Spatial table '${tableName}' already exists`,
                alreadyExists: true,
                tableName,
                geometryColumn,
                geometryType: rawTypeInt !== null && existingGeomType !== "UNKNOWN" ? existingGeomType : geometryType,
                dimension: rawTypeInt !== null ? existingDim : dimension,
                srid: existingSrid,
              };
            } else {
              return formatHandlerError(
                new Error(
                  `Table '${tableName}' already exists with geometry column(s) '${existingGeomCols.join(", ")}', which differs from requested '${geometryColumn}'.`,
                ),
              );
            }
          } else {
            return formatHandlerError(
              new Error(`Table '${tableName}' already exists but is not a spatial table.`),
            );
          }
        } else if (spatialRows && spatialRows.length > 0) {
          return {
            success: false,
            error: `Table '${tableName}' does not exist, but orphaned spatial metadata was found in geometry_columns. Please clean up geometry_columns first.`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        // Guard against temp schema shadowing: SpatiaLite's AddGeometryColumn issues unqualified
        // ALTER TABLE / CREATE TRIGGER statements which SQLite resolves against temp before main.
        const tempConflictCheck = await adapter.executeReadQuery(
          `SELECT name, type FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
          [tableName],
        );
        if (tempConflictCheck.rows != null && tempConflictCheck.rows.length > 0) {
          const tempType = rowString(tempConflictCheck.rows[0], "type", "table");
          return {
            success: false,
            error: `Cannot create spatial table '${tableName}' because a temporary ${tempType} with that name exists in the temp schema and would shadow SpatiaLite DDL operations.`,
            code: tempType === "view" ? "VIEW_ALREADY_EXISTS" : "TABLE_ALREADY_EXISTS",
            category: "resource" as const,
            suggestion: `Drop the temporary ${tempType} 'temp.${tableName}' first or choose a different table name.`,
            recoverable: false,
          };
        }

        // Ensure atomicity (use savepoint if already inside an active transaction)
        let wasInTransaction = false;
        const savepointName = "spatialite_create_table";
        const rollbackAtomic = (): void => {
          try {
            if (!wasInTransaction) {
              adapter.rollbackTransaction();
            } else {
              adapter.rollbackToSavepoint(savepointName);
              adapter.releaseSavepoint(savepointName);
            }
          } catch {
            // Transaction may have already been rolled back
          }
        };
        const commitAtomic = (): void => {
          if (!wasInTransaction) {
            adapter.commitTransaction();
          } else {
            adapter.releaseSavepoint(savepointName);
          }
        };

        try {
          adapter.beginTransaction();
        } catch (e: unknown) {
          if (e instanceof Error && e.message.includes("within a transaction")) {
            wasInTransaction = true;
            adapter.savepoint(savepointName);
          } else {
            throw e;
          }
        }

        try {
          // Create base table
          await adapter.executeWriteQuery(
            `CREATE TABLE ${sanitizeIdentifier(tableName)} (${columns.join(", ")})`,
          );

          // Add geometry column using SpatiaLite
          // NOTE: AddGeometryColumn is a SELECT function, must use executeReadQuery
          const addResult = await adapter.executeReadQuery(
            `SELECT AddGeometryColumn(?, ?, CAST(? AS INTEGER), ?, ?) as res`,
            [tableName, geometryColumn, input.srid, geometryType, dimension],
          );
          
          const successVal = addResult.rows?.[0]?.["res"];
          if (successVal === 0) {
            rollbackAtomic();
            if (input.srid !== 4326 && input.srid !== -1 && input.srid !== 0) {
              const sridCheck = await adapter.executeReadQuery(
                `SELECT 1 FROM spatial_ref_sys WHERE srid = ? LIMIT 1`,
                [input.srid],
              );
              if (!sridCheck.rows || sridCheck.rows.length === 0) {
                return {
                  success: false,
                  error: `Invalid SRID ${String(input.srid)}: not found in spatial_ref_sys.`,
                  code: "VALIDATION_ERROR",
                  category: "validation" as const,
                  suggestion:
                    "Use a valid EPSG SRID from spatial_ref_sys (e.g., 4326 for WGS84, 3857 for Web Mercator, or -1 for undefined Cartesian).",
                  recoverable: false,
                };
              }
            }
            return {
              success: false,
              error: `Failed to create geometry column '${geometryColumn}'. Table creation rolled back.`,
              code: "SPATIALITE_CREATE_FAILED",
              category: "internal" as const,
              recoverable: false,
            };
          }

          // Verify the geometry column was created on main table
          const verifyResult = await adapter.executeReadQuery(
            `SELECT name FROM pragma_table_info(?, 'main') WHERE LOWER(name) = LOWER(?)`,
            [tableName, geometryColumn],
          );
          if (!verifyResult.rows || verifyResult.rows.length === 0) {
            rollbackAtomic();
            return {
              success: false,
              error: `Failed to verify geometry column '${geometryColumn}'.`,
              code: "SPATIALITE_CREATE_FAILED",
              category: "internal" as const,
              recoverable: false,
            };
          }
          
          commitAtomic();
          adapter.clearSchemaCache();
          adapter.emit("schemaChanged");
        } catch (e) {
          rollbackAtomic();
          throw e;
        }

        return {
          success: true,
          message: `Spatial table '${tableName}' created`,
          tableName,
          geometryColumn,
          geometryType,
          dimension,
          srid: input.srid,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
