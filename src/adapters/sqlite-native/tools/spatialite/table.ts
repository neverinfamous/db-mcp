/**
 * SpatiaLite Create Table Tool Implementation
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
import { ensureSpatialite } from "./loader.js";
import { SpatialiteCreateTableOutputSchema } from "../../../sqlite/schemas/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import {
  RESERVED_SPATIAL_COLUMNS,
  normalizeSpatialTableName,
  normalizeSpatialColumnName,
  verifyExistingSpatialTable,
} from "./table-helpers.js";
import { getKnownSchemas } from "./analysis-targets.js";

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
          const rawTblVal = aliased["tableName"];
          const hasTableName =
            typeof rawTblVal === "string" && rawTblVal.trim() !== "";
          if (!hasTableName && typeof aliased["geometryColumn"] === "string") {
            let trimmedGeom = aliased["geometryColumn"]
              .trim()
              .replace(/\s*\.\s*/g, ".");
            const outerUnquoted = unquoteIdentifier(trimmedGeom);
            if (
              outerUnquoted !== trimmedGeom &&
              outerUnquoted.trim() !== ""
            ) {
              trimmedGeom = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
            }
            const firstRef = parseTableReference(trimmedGeom);
            if (
              firstRef.schema !== undefined &&
              firstRef.table.trim() !== ""
            ) {
              const secondRef = parseTableReference(firstRef.table.trim());
              if (
                secondRef.schema !== undefined &&
                secondRef.table.trim() !== ""
              ) {
                aliased["tableName"] =
                  `${firstRef.schema.trim()}.${secondRef.schema.trim()}`;
                aliased["geometryColumn"] = secondRef.table.trim();
              } else {
                aliased["tableName"] = firstRef.schema.trim();
                aliased["geometryColumn"] = firstRef.table.trim();
              }
            }
          }
        }
        const rawGeometryColumnProvided =
          isRecord(aliased) &&
          typeof aliased["geometryColumn"] === "string" &&
          aliased["geometryColumn"].trim() !== "";
        const input = CreateSpatialTableSchema.parse(aliased);

        ensureSpatialite(adapter);

        let rawGeomColInput = input.geometryColumn;
        let tableName = normalizeSpatialTableName(input.tableName);
        const parsedTableRef = parseTableReference(tableName);
        if (
          parsedTableRef.schema !== undefined &&
          parsedTableRef.schema.toLowerCase() !== "main"
        ) {
          const schemaLower = parsedTableRef.schema.toLowerCase();
          const knownSchemas =
            schemaLower === "temp"
              ? ["main", "temp"]
              : await getKnownSchemas(adapter);
          if (
            !knownSchemas.includes(schemaLower) &&
            parsedTableRef.table.trim() !== "" &&
            !parsedTableRef.table.includes(".") &&
            (!rawGeometryColumnProvided ||
              normalizeSpatialColumnName(
                rawGeomColInput,
                parsedTableRef.schema,
              ).toLowerCase() === parsedTableRef.table.toLowerCase())
          ) {
            tableName = parsedTableRef.schema;
            rawGeomColInput = parsedTableRef.table;
          } else {
            throw new ValidationError(
              `Invalid identifier "${tableName}": SpatiaLite spatial tables are only supported in the 'main' schema.`,
              "VALIDATION_ERROR",
            );
          }
        }
        const geometryColumn = normalizeSpatialColumnName(
          rawGeomColInput,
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
            error:
              e instanceof Error ? e.message : "Invalid geometry column name",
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
          const typeMatch = /^([A-Z]+)\s*(?:\(\s*\d+(?:\s*,\s*\d+)?\s*\))?$/.exec(
            colTypeRaw,
          );
          const baseType = typeMatch?.[1] ?? "";

          if (
            !typeMatch ||
            !(VALID_COLUMN_TYPES as readonly string[]).includes(baseType)
          ) {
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

        const existingCheckResult = await verifyExistingSpatialTable(adapter, {
          tableName,
          geometryColumn,
          geometryType,
          dimension,
          srid: input.srid,
          additionalColumns: input.additionalColumns,
        });
        if (existingCheckResult !== null) {
          return existingCheckResult;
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
